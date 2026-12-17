/**
 * Core: the host-agnostic heart of the plugin.
 *
 * Everything here runs with no DSH context, no web server and no running
 * llama-server. Hosts (DSH adapter, standalone server) only translate
 * transport: they mount `handlers` on their own router and apply the guard
 * named by each `ROUTE_SPECS` entry. That is what lets one implementation
 * serve the DSH panel and the standalone Web UI without a second copy of the
 * logic — and it is why the policy functions below (`actionState`,
 * `capabilities`) are the only place a switch is read.
 *
 * `lib/` holds the vendored modules that actually talk to the world (CLI,
 * files, ports, router HTTP). They are injected through `services` so tests
 * can replace any one of them without a subprocess.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { normalizeConfig } from './config.js';
import { createJobRunner } from './jobs/runner.js';
import { createJobStore } from './jobs/store.js';
import { ROUTE_SPECS, actionStatus, paramStatus } from './routes/registry.js';
import { BOUNDARIES, CAPABILITY_NOTES, FLAG_MAP, MENU_MAP } from '../lib/capabilities.js';
import {
  LAUNCH_TARGETS, READ_ACTIONS, TARGET_META, WRITE_ACTIONS,
  describeExit, incompatibleLauncherOption, launchLauncher, openWithShell, resolveLauncherRoot,
  runHubCommand, targetAvailable,
} from '../lib/launcher.js';
import { readLocale } from '../lib/i18n.js';
import { createLogger, tailLines } from '../lib/log.js';
import { launchWithChoice, readLaunchMenus } from '../lib/menus.js';
import { applyParamAndRebuild, applyParamChange, planParamChange } from '../lib/params.js';
import { collectStatus, httpGetJson, summarizeStatus, tcpProbe } from '../lib/probe.js';
import { listPortOwners, stopPortService } from '../lib/procs.js';
import { readDoc, readFreshness, readIni, readInventory } from '../lib/readers.js';
import { listRouterModels, loadRouterModel, unloadRouterModel, wakeRouterModel } from '../lib/router.js';
import { applyRouterKnob, planRouterKnob, readRouterKnobs } from '../lib/router-knobs.js';
import { buildLlamaCpp } from '../lib/setup/build.js';
import { detectEnvironment } from '../lib/setup/detect.js';
import { installLlamaCpp } from '../lib/setup/install-llamacpp.js';
import { importModel, planModelImport } from '../lib/setup/models.js';
import { installPayload, probeLauncherContract } from '../lib/setup/payload.js';
import { appendProfilePatch } from '../lib/setup/profile.js';
import { runInferenceSmoke, startManagedRouter } from '../lib/setup/router.js';
import { collectSetupState, readChatDir } from '../lib/setup/state.js';
import {
  buildMetricsRecord, collectLiveMetrics, probeSystemUsage,
} from '../lib/metrics/collect.js';
import { compareMetrics } from '../lib/metrics/compare.js';
import { readOverridesTuning } from '../lib/metrics/overrides.js';
import { createMetricsStore } from '../lib/metrics/store.js';
import { L, currentLang, localizeDeep } from '../lib/msg.js';

const STATUS_CACHE_MS = 1500;

/** Kinds the jobs route accepts; each maps to one handler below. */
const SETUP_JOB_KINDS = ['download-llamacpp', 'build-llamacpp', 'install-payload', 'apply-update'];
const JOB_ID_RE = /^[A-Za-z0-9._-]+$/;
const APPLY_UPDATE_ARGS = ['--fix-moe', '--accept-new', '--yes'];

/**
 * @param {{ config?: object, services?: object }} [options]
 * @returns {object} core facade: config, capabilities, handlers
 */
export function createCore(options = {}) {
  const cfg = normalizeConfig(options.config);
  const given = options.services && typeof options.services === 'object' ? options.services : {};

  const logger = createLogger(cfg.logPath);
  const log = (line) => logger.write(line);

  /** Test seams first: a fake replaces exactly one collaborator. */
  const deps = {
    resolveLauncherRoot,
    runHubCommand,
    collectStatus,
    readFreshness,
    readInventory,
    readIni,
    readDoc,
    readLaunchMenus,
    launchWithChoice,
    launchLauncher,
    openWithShell,
    targetAvailable,
    planParamChange,
    applyParamChange,
    applyParamAndRebuild,
    listPortOwners,
    stopPortService,
    listRouterModels,
    loadRouterModel,
    unloadRouterModel,
    wakeRouterModel,
    readRouterKnobs,
    planRouterKnob,
    applyRouterKnob,
    tailLines,
    // setup wizard (T11–T15)
    probePort: tcpProbe,
    httpGetJson,
    detectEnvironment,
    installLlamaCpp,
    probeLauncherContract,
    installPayload,
    buildLlamaCpp,
    appendProfilePatch,
    importModel,
    planModelImport,
    readChatDir,
    collectSetupState,
    startManagedRouter,
    runInferenceSmoke,
    // i18n (T07)
    readLocale,
    // metrics (T08–T10)
    collectLiveMetrics,
    probeSystemUsage,
    buildMetricsRecord,
    compareMetrics,
    readOverridesTuning,
    ...given,
  };

  const rootInfo = () => deps.resolveLauncherRoot(cfg.launcherRoot);
  const root = () => rootInfo().root;

  // Probe payloads contain localized display strings, so each language keeps
  // its own cache bucket (and its own in-flight probe).
  let statusCaches = new Map();
  let applyChain = Promise.resolve();

  function invalidateStatusCache() {
    statusCaches = new Map();
  }

  /** Uniform failure: handlers resolve rather than reject, so adapters stay thin. */
  async function safe(run) {
    try {
      return await run();
    } catch (error) {
      return { ok: false, error: String(error?.message ?? error) };
    }
  }

  // ------------------------------------------------------------------ policy

  function capabilities() {
    const r = root();
    // Tables in lib/capabilities.js and lib/launcher.js are module constants
    // (evaluated at import), so they are localized here, per request.
    return localizeDeep({
      allowLaunch: cfg.allowLaunch,
      allowLauncherWrites: cfg.allowLauncherWrites,
      launchTargets: LAUNCH_TARGETS.map((key) => ({
        key,
        port: TARGET_META[key].port,
        label: TARGET_META[key].label,
        interactive: TARGET_META[key].interactive,
        bat: path.join(r || '<launcherRoot>', TARGET_META[key].bat),
        url: `http://127.0.0.1:${TARGET_META[key].port}/`,
        available: deps.targetAvailable(r, key),
      })),
      readActions: Object.entries(READ_ACTIONS).map(([id, spec]) => ({
        id, title: spec.title, note: spec.note, enabled: true, kind: spec.kind, args: spec.args,
      })),
      writeActions: Object.entries(WRITE_ACTIONS).map(([id, spec]) => ({
        id, title: spec.title, note: spec.note,
        enabled: cfg.allowLauncherWrites,
        args: spec.args,
        reason: cfg.allowLauncherWrites ? null : 'allowLauncherWrites: true required',
      })),
      openTargets: [
        { id: 'docs', title: 'docs folder', target: path.join(r || '<launcherRoot>', 'launcher', 'docs') },
        { id: 'models', title: 'MODELS.md', target: path.join(r || '<launcherRoot>', 'launcher', 'docs', 'MODELS.md') },
        { id: 'menu', title: 'llama-hub menu', target: path.join(r || '<launcherRoot>', 'llama-hub.bat') },
      ],
      entry: { script: cfg.entryScript, root: r, rootExists: rootInfo().rootExists, rootSource: rootInfo().source },
      menu: MENU_MAP,
      flags: FLAG_MAP,
      capabilityNotes: CAPABILITY_NOTES,
      boundaries: BOUNDARIES,
      paramWrites: cfg.allowLauncherWrites,
      router: {
        manage: cfg.allowLaunch,
        base: cfg.routerBase,
        keyEnv: cfg.routerApiKeyEnv,
        endpoints: { list: '/v1/models', load: '/models/load', unload: '/models/unload' },
      },
      stop: { enabled: cfg.allowLaunch },
      ports: cfg.ports,
    });
  }

  function paramsFreshness() {
    try {
      return deps.readFreshness(cfg);
    } catch (error) {
      return { ok: false, stale: null, staleMs: null, error: String(error?.message ?? error) };
    }
  }

  function freshnessWarnings(fresh) {
    if (!fresh || fresh.stale !== true) return [];
    const seconds = fresh.staleBy === 'mtime' && Number.isFinite(Number(fresh.staleMs))
      ? Math.max(1, Math.round(Number(fresh.staleMs) / 1000))
      : null;
    return [{
      code: 'params_stale',
      reason: fresh.reason || null,
      message: 'preset-overrides.json is newer than models-config.ini'
        + (seconds === null ? '' : ` (${seconds}s behind)`)
        + ': rebuild with "apply update (--yes)", then restart the Router.',
    }];
  }

  /** Action gate: the one place a capability switch is consulted. */
  function actionState(action) {
    if (typeof action !== 'string' || !action) return { ok: false, reason: 'missing action' };
    if (READ_ACTIONS[action]) return { ok: true };
    if (WRITE_ACTIONS[action]) {
      return cfg.allowLauncherWrites
        ? { ok: true }
        : { ok: false, reason: 'allowLauncherWrites=false: writing the launcher repo is disabled' };
    }
    if (action.startsWith('launch:')) {
      const target = action.slice('launch:'.length);
      if (!TARGET_META[target]) return { ok: false, reason: `unknown launch target: ${target}` };
      if (!deps.targetAvailable(root(), target)) {
        return { ok: false, reason: `launch script missing (retired target): ${TARGET_META[target].bat}` };
      }
      return cfg.allowLaunch
        ? { ok: true }
        : { ok: false, reason: 'allowLaunch=false: starting services is disabled' };
    }
    if (action.startsWith('open:')) return { ok: true };
    return { ok: false, reason: `unsupported action: ${action}` };
  }

  // ------------------------------------------------------------- executors

  /** Parse the launcher's `--json` output; undefined when it is not usable. */
  function parseJsonOutput(text) {
    const raw = String(text || '');
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start < 0 || end <= start) return undefined;
    try {
      return JSON.parse(raw.slice(start, end + 1));
    } catch {
      return undefined;
    }
  }

  /**
   * Launcher params JSON carries a small fixed vocabulary of tunable labels
   * (the launcher's TUNABLE table). Translate the labels the panel renders;
   * unknown labels pass through unchanged.
   */
  function localizeLauncherParamsData(data) {
    if (!data || !Array.isArray(data.models)) return data;
    return {
      ...data,
      models: data.models.map((model) => ({
        ...model,
        tunables: Array.isArray(model.tunables)
          ? model.tunables.map((tunable) => ({
            ...tunable,
            label: typeof tunable.label === 'string' ? L(tunable.label) : tunable.label,
          }))
          : model.tunables,
      })),
    };
  }

  async function runReadAction(action) {
    const spec = READ_ACTIONS[action];
    if (!spec) throw new Error(`unsupported read action: ${action}`);
    const outputBudget = spec.json ? Math.max(cfg.maxOutputChars, 200000) : cfg.maxOutputChars;
    const result = await deps.runHubCommand({
      root: root(),
      entryScript: cfg.entryScript,
      pythonPath: cfg.pythonPath,
      args: spec.args,
      timeoutMs: cfg.timeoutMs,
      maxOutputChars: outputBudget,
    });
    const contractError = action === 'params-json' ? incompatibleLauncherOption(result, spec.args) : null;
    const verdict = contractError?.error || result.error || describeExit(spec.kind, { ...result, timeoutMs: cfg.timeoutMs });
    log(`action=${action} exit=${result.exitCode} timedOut=${result.timedOut} ms=${result.elapsedMs}`);
    const data = spec.json ? localizeLauncherParamsData(parseJsonOutput(result.text)) : undefined;
    return {
      type: 'command',
      action,
      title: L(spec.title),
      ok: result.ok,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      elapsedMs: result.elapsedMs,
      verdict,
      ...contractError,
      truncated: result.truncated,
      charCount: result.charCount,
      python: result.command?.python,
      // Two different things: `json` says the route is machine-readable,
      // `data` is the parsed payload the panel actually renders. Dropping
      // `data` leaves the panel with a text blob it cannot use.
      json: Boolean(spec.json),
      data,
      text: result.text,
    };
  }

  async function runWriteAction(action, options = {}) {
    const spec = WRITE_ACTIONS[action];
    if (!spec) throw new Error(`unsupported write action: ${action}`);
    if (!cfg.allowLauncherWrites) {
      return {
        type: 'refused', action, ok: false,
        error: 'allowLauncherWrites=false: refusing to write the launcher repo',
      };
    }
    const args = Array.isArray(options.args) ? options.args : spec.args;
    const result = await deps.runHubCommand({
      root: root(),
      entryScript: cfg.entryScript,
      pythonPath: cfg.pythonPath,
      args,
      timeoutMs: Math.max(cfg.timeoutMs, 120000),
      maxOutputChars: cfg.maxOutputChars,
    });
    const verdict = result.error ? result.error : describeExit(spec.kind, { ...result, timeoutMs: cfg.timeoutMs });
    log(`write action=${action} exit=${result.exitCode} ms=${result.elapsedMs}`);
    return {
      type: 'command',
      action,
      title: L(spec.title),
      ok: result.ok,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      elapsedMs: result.elapsedMs,
      verdict,
      truncated: result.truncated,
      charCount: result.charCount,
      text: result.text,
      wrote: cfg.allowLauncherWrites,
    };
  }

  function runLaunch(target) {
    if (!cfg.allowLaunch) {
      return { type: 'refused', action: `launch:${target}`, ok: false, error: 'allowLaunch=false: refusing to start a service' };
    }
    const result = deps.launchLauncher({ root: root(), target });
    const freshness = paramsFreshness();
    log(`launch target=${target} ok=${result.ok}`);
    return { type: 'launch', action: `launch:${target}`, ...result, freshness, warnings: freshnessWarnings(freshness) };
  }

  function runOpen(what) {
    const r = root();
    let target = '';
    if (what === 'docs') target = path.join(r, 'launcher', 'docs');
    else if (what === 'models') target = path.join(r, 'launcher', 'docs', 'MODELS.md');
    else if (what === 'menu') target = path.join(r, 'llama-hub.bat');
    else if (what.startsWith('webui:')) {
      const key = what.slice('webui:'.length);
      const meta = TARGET_META[key];
      if (!meta) return { type: 'refused', action: `open:${what}`, ok: false, error: `unknown port key: ${key}` };
      target = `http://127.0.0.1:${meta.port}/`;
    } else {
      return { type: 'refused', action: `open:${what}`, ok: false, error: `unknown open target: ${what}` };
    }
    const result = deps.openWithShell(target);
    log(`open what=${what} ok=${result.ok}`);
    return { type: 'open', action: `open:${what}`, ...result };
  }

  // -------------------------------------------------------------- handlers

  async function getStatus() {
    return safe(async () => {
      const lang = currentLang();
      let bucket = statusCaches.get(lang);
      if (!bucket) {
        bucket = { at: 0, payload: null, pending: null };
        statusCaches.set(lang, bucket);
      }
      const now = Date.now();
      if (bucket.payload && now - bucket.at < STATUS_CACHE_MS) {
        return { ok: true, status: { ...bucket.payload, capabilities: capabilities() } };
      }
      if (!bucket.pending) {
        const probe = typeof given.probe === 'function' ? given.probe : (c) => deps.collectStatus(c);
        bucket.pending = (async () => ({ ...(await probe(cfg)), params: paramsFreshness() }))();
      }
      try {
        const payload = await bucket.pending;
        bucket.at = Date.now();
        bucket.payload = payload;
        return { ok: true, status: { ...payload, capabilities: capabilities() } };
      } finally {
        bucket.pending = null;
      }
    });
  }

  async function runAction(input) {
    return safe(async () => {
      // POST bodies arrive as objects; internal callers may still pass a string.
      const payload = typeof input === 'string' ? { action: input } : (input && typeof input === 'object' ? input : {});
      const action = String(payload.action ?? '');
      const state = actionState(action);
      if (!state.ok) return { ok: false, action, code: 'action_disabled', error: state.reason };
      if (READ_ACTIONS[action]) {
        const result = await runReadAction(action);
        if (result.code === 'launcher_contract_old') return { ok: false, action, code: result.code, error: result.error, result };
        if (action === 'params-json' && result.data && (!result.ok || result.data.ok !== true)) {
          return {
            ok: false, action,
            code: result.data.error?.code || 'command_failed',
            error: result.data.error?.message || result.verdict,
            result,
          };
        }
        return { ok: true, result };
      }
      if (WRITE_ACTIONS[action]) {
        // `apply` normally refuses to write when update_launchers found new
        // models (exit 2). The panel can ask for the confirmation-gated run:
        // { action: 'apply', acceptNew: true } adds --accept-new.
        const override = action === 'apply' && payload.acceptNew === true
          ? { args: [...WRITE_ACTIONS.apply.args, '--accept-new'] }
          : undefined;
        return { ok: true, result: await runWriteAction(action, override) };
      }
      if (action.startsWith('launch:')) return { ok: true, result: runLaunch(action.slice('launch:'.length)) };
      if (action.startsWith('open:')) return { ok: true, result: runOpen(action.slice('open:'.length)) };
      return { ok: false, action, code: 'action_unknown', error: `unsupported action: ${action}` };
    });
  }

  function getLogs() {
    const files = [];
    for (const file of cfg.logFiles) {
      const tail = deps.tailLines(file, 200);
      files.push({
        id: file, label: path.basename(file), path: file,
        exists: tail.exists, bytes: tail.bytes, lines: tail.lines, error: tail.error,
      });
    }
    if (cfg.logPath) {
      const own = deps.tailLines(cfg.logPath, 120);
      files.push({
        id: 'plugin', label: 'plugin log', path: cfg.logPath,
        exists: own.exists, bytes: own.bytes, lines: own.lines, error: own.error,
      });
    }
    return { ok: true, logs: { generatedAt: new Date().toISOString(), files, configured: cfg.logFiles.length } };
  }

  const getInventory = () => safe(async () => deps.readInventory(cfg));
  const getIni = () => safe(async () => deps.readIni(cfg));
  const getDoc = (name) => safe(async () => deps.readDoc(cfg, name));

  async function planParam(input) {
    return safe(async () => {
      const payload = input && typeof input === 'object' ? input : {};
      const result = await deps.planParamChange(cfg, payload);
      log(`param-plan rel=${payload.rel ?? '-'} key=${payload.key ?? '-'} ok=${result.ok}`);
      return result;
    });
  }

  function serializeApply(task) {
    const next = applyChain.then(task, task);
    applyChain = next.then(() => undefined, () => undefined);
    return next;
  }

  async function applyParamWithRebuild(payload) {
    const result = await deps.applyParamAndRebuild(cfg, payload, { runRebuild: () => runWriteAction('apply') });
    invalidateStatusCache();
    const freshness = paramsFreshness();
    const rebuild = result.rebuild ? {
      ok: result.rebuild.ok === true,
      skipped: result.rebuild.skipped === true,
      exitCode: Number.isFinite(result.rebuild.exitCode) ? result.rebuild.exitCode : null,
      timedOut: result.rebuild.timedOut === true,
      verdict: result.rebuild.verdict || result.rebuild.reason || null,
      tail: result.rebuild.text ? String(result.rebuild.text).split('\n').slice(-20).join('\n') : '',
    } : null;
    return { ...result, rebuild, freshness, pendingRebuild: freshness.stale === true };
  }

  async function applyParam(input) {
    return safe(async () => {
      const payload = input && typeof input === 'object' ? input : {};
      if (!cfg.allowLauncherWrites) {
        return { ok: false, code: 'write_disabled', error: 'allowLauncherWrites=false: refusing to write preset-overrides.json' };
      }
      if (payload.rebuild === true) return serializeApply(() => applyParamWithRebuild(payload));
      const result = await deps.applyParamChange(cfg, payload);
      if (result.ok) invalidateStatusCache();
      const freshness = result.ok ? paramsFreshness() : null;
      const pendingRebuild = Boolean(freshness && freshness.stale === true);
      log(`param-apply rel=${payload.rel ?? '-'} key=${payload.key ?? '-'} ok=${result.ok}`);
      if (!result.ok) return result;
      return {
        ...result,
        pendingRebuild,
        freshness,
        warnings: pendingRebuild
          ? [{
            code: 'params_pending_rebuild',
            message: 'Written to preset-overrides.json, but models-config.ini is still old: apply update (--yes), then restart the Router.',
          }]
          : [],
      };
    });
  }

  const getLaunchMenu = () => safe(async () => deps.readLaunchMenus(cfg));

  async function launchChoice(input) {
    return safe(async () => {
      const payload = input && typeof input === 'object' ? input : {};
      if (!cfg.allowLaunch) {
        return { ok: false, code: 'launch_disabled', error: 'allowLaunch=false: refusing to start a service' };
      }
      const menu = await deps.readLaunchMenus(cfg);
      if (!menu.ok) return menu;
      const wanted = String(payload.target || '');
      if (TARGET_META[wanted] && !deps.targetAvailable(root(), wanted)) {
        return { ok: false, code: 'bat_missing', error: `launch script missing: ${TARGET_META[wanted].bat}` };
      }
      const target = (menu.targets || []).find((item) => item.key === wanted);
      if (!target) {
        return {
          ok: false, code: 'target_not_interactive',
          error: `"${wanted}" is not an interactive target (available: ${(menu.targets || []).map((i) => i.key).join(' / ')})`,
        };
      }
      const choice = Math.trunc(Number(payload.choice));
      if (!Number.isFinite(choice) || choice < 1 || choice > target.entries.length) {
        return { ok: false, code: 'choice_invalid', error: `choice out of range: ${target.key} has 1-${target.entries.length}` };
      }
      const picked = target.entries[choice - 1];
      const result = deps.launchWithChoice({
        root: menu.root,
        target: target.key,
        bat: path.join(menu.root, 'launcher', target.script),
        choice,
        label: picked.label,
        answers: picked.answers,
        exitChoice: target.exitChoice,
      });
      log(`launch-choice target=${target.key} choice=${choice} ok=${result.ok}`);
      return result;
    });
  }

  /** config > credentials service > env; only the source is ever returned. */
  async function resolveRouterKey() {
    if (cfg.routerApiKey) return { value: cfg.routerApiKey, source: 'config' };
    const credentials = given.credentials;
    if (credentials && (typeof credentials.resolve === 'function' || typeof credentials.get === 'function')) {
      try {
        const resolved = typeof credentials.resolve === 'function'
          ? await credentials.resolve(cfg.routerApiKeyEnv)
          : await credentials.get(cfg.routerApiKeyEnv);
        const value = typeof resolved === 'string'
          ? resolved
          : (resolved && typeof resolved.value === 'string' ? resolved.value : undefined);
        if (value) return { value, source: 'service' };
      } catch { /* fall through to env */ }
    }
    const fromEnv = process.env[cfg.routerApiKeyEnv];
    if (typeof fromEnv === 'string' && fromEnv !== '') return { value: fromEnv, source: 'env' };
    return { value: undefined, source: 'none' };
  }

  /**
   * The inference smoke never sends the router API key to an arbitrary URL:
   * a caller-supplied routerBase is accepted only when it is a loopback http
   * address without credentials.
   */
  function smokeRouterBase(raw) {
    const fallback = cfg.routerBase;
    if (typeof raw !== 'string' || !raw.trim()) return fallback;
    const text = raw.trim().replace(/\/+$/, '');
    let url;
    try { url = new URL(text); } catch { return null; }
    if (url.protocol !== 'http:' || url.username || url.password) return null;
    const host = url.hostname.toLowerCase();
    if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1' && host !== '[::1]') return null;
    return text;
  }

  async function routerModels() {
    return safe(async () => {
      const key = await resolveRouterKey();
      if (!key.value) {
        const probe = await deps.listRouterModels(cfg, '', 'none');
        if (probe.ok) return { ...probe, keyReady: false };
        return {
          ok: false, code: 'key_missing',
          error: `router needs an API key, but ${cfg.routerApiKeyEnv} was not resolved`,
          keyEnv: cfg.routerApiKeyEnv, keyReady: false,
        };
      }
      return { ...(await deps.listRouterModels(cfg, key.value, key.source)), keyReady: true };
    });
  }

  async function routerLoad(input) {
    return safe(async () => {
      const payload = input && typeof input === 'object' ? input : {};
      if (!cfg.allowLaunch) return { ok: false, code: 'launch_disabled', error: 'allowLaunch=false' };
      const key = await resolveRouterKey();
      if (!key.value) return { ok: false, code: 'key_missing', error: `${cfg.routerApiKeyEnv} not resolved` };
      const result = await deps.loadRouterModel(cfg, key.value, payload.model);
      const freshness = paramsFreshness();
      log(`router-load model=${payload.model ?? '-'} ok=${result.ok}`);
      return { ...result, freshness, warnings: freshnessWarnings(freshness) };
    });
  }

  async function routerUnload(input) {
    return safe(async () => {
      const payload = input && typeof input === 'object' ? input : {};
      if (!cfg.allowLaunch) return { ok: false, code: 'launch_disabled', error: 'allowLaunch=false' };
      const key = await resolveRouterKey();
      if (!key.value) return { ok: false, code: 'key_missing', error: `${cfg.routerApiKeyEnv} not resolved` };
      const result = await deps.unloadRouterModel(cfg, key.value, payload.model);
      log(`router-unload model=${payload.model ?? '-'} ok=${result.ok}`);
      return result;
    });
  }

  async function routerWake(input) {
    return safe(async () => {
      const payload = input && typeof input === 'object' ? input : {};
      if (!cfg.allowLaunch) return { ok: false, code: 'launch_disabled', error: 'allowLaunch=false' };
      const key = await resolveRouterKey();
      if (!key.value) return { ok: false, code: 'key_missing', error: `${cfg.routerApiKeyEnv} not resolved` };
      const result = await deps.wakeRouterModel(cfg, key.value, payload.model);
      log(`router-wake model=${payload.model ?? '-'} ok=${result.ok} ms=${result.elapsedMs ?? '-'}`);
      return result;
    });
  }

  async function routerKnobs() {
    return safe(async () => ({
      ...(await deps.readRouterKnobs(cfg)),
      canWrite: Boolean(cfg.allowLauncherWrites),
    }));
  }

  const planRouterKnobHandler = (input) => safe(async () => (
    deps.planRouterKnob(cfg, input && typeof input === 'object' ? input : {})
  ));

  async function applyRouterKnobHandler(input) {
    return safe(async () => {
      const payload = input && typeof input === 'object' ? input : {};
      if (!cfg.allowLauncherWrites) {
        return { ok: false, code: 'write_disabled', error: 'allowLauncherWrites=false: refusing to write models-config.bat' };
      }
      const result = await deps.applyRouterKnob(cfg, payload);
      log(`router-knob set key=${payload.key ?? '-'} ok=${result.ok}`);
      return result;
    });
  }

  const getPortOwners = () => safe(async () => deps.listPortOwners({ ports: Object.values(cfg.ports), root: root() }));

  async function stopService(input) {
    return safe(async () => {
      const payload = input && typeof input === 'object' ? input : {};
      if (!cfg.allowLaunch) return { ok: false, code: 'launch_disabled', error: 'allowLaunch=false' };
      let port = null;
      if (payload.target) {
        const meta = TARGET_META[String(payload.target)];
        if (!meta) return { ok: false, code: 'target_unknown', error: `unknown launch target: ${payload.target}` };
        port = cfg.ports[String(payload.target)] ?? meta.port;
      } else {
        port = Math.trunc(Number(payload.port));
      }
      if (!(port > 0 && port < 65536)) return { ok: false, code: 'bad_port', error: 'missing target or a valid port' };
      const result = await deps.stopPortService({ port, root: root() });
      log(`stop port=${port} ok=${result.ok}`);
      return result;
    });
  }

  // ------------------------------------------------------- setup wizard / jobs

  /** Records live next to jobs: explicit userDataDir, else under the deployment, else tmp. */
  function userDataDir() {
    if (cfg.userDataDir) return path.resolve(cfg.userDataDir);
    const r = root();
    if (r) return path.join(r, '.llamacpp-panel');
    return path.join(os.tmpdir(), 'llamacpp-panel');
  }

  function writeRecord(name, record) {
    try {
      const dir = userDataDir();
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, name);
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
      fs.renameSync(tmp, file);
      return true;
    } catch (error) {
      log(`record write failed name=${name} error=${String(error?.message ?? error)}`);
      return false;
    }
  }

  let jobs = null;

  /** Lazily created so read-only deployments never touch the jobs directory. */
  function ensureJobs() {
    if (jobs) return jobs;
    const store = createJobStore({ dir: path.join(userDataDir(), 'jobs') });
    store.recover();
    const jobHandlers = {
      'download-llamacpp': async ({ input, signal, progress, log: jobLog }) => {
        const result = await deps.installLlamaCpp({
          launcherRoot: root(),
          pythonPath: cfg.pythonPath,
          ports: cfg.ports,
          input,
          signal,
          progress,
          log: jobLog,
        });
        writeRecord('install-record.json', {
          source: 'download',
          version: result.version ?? null,
          build: result.build ?? null,
          tag: result.tag ?? null,
          variant: result.variant ?? null,
          assets: result.assets ?? [],
          installedAt: new Date().toISOString(),
        });
        invalidateStatusCache();
        return result;
      },
      'build-llamacpp': async ({ input, signal, progress, log: jobLog }) => {
        const result = await deps.buildLlamaCpp({
          launcherRoot: root(),
          input,
          signal,
          progress,
          log: jobLog,
        });
        writeRecord('install-record.json', {
          source: result.source === 'imported' ? 'imported' : 'build',
          version: result.version ?? null,
          build: null,
          variant: result.variant ?? null,
          installedAt: new Date().toISOString(),
        });
        invalidateStatusCache();
        return result;
      },
      'install-payload': async ({ input, progress, log: jobLog }) => {
        progress({ phase: 'install', pct: 30 });
        const result = deps.installPayload({
          launcherRoot: root(),
          apply: true,
          force: input?.force === true,
        });
        if (result.ok !== true) {
          const failure = new Error(result.error || L("安装启动器载荷失败"));
          failure.code = result.code || 'install_payload_failed';
          failure.detail = result;
          throw failure;
        }
        jobLog(`payload ${result.changed?.length ?? 0} changed, ${result.unchanged?.length ?? 0} unchanged`);
        progress({ phase: 'done', pct: 99 });
        invalidateStatusCache();
        return result;
      },
      'apply-update': async ({ progress, log: jobLog }) => {
        const r = root();
        const chatDir = deps.readChatDir(r);
        const runStep = (args) => deps.runHubCommand({
          root: r,
          entryScript: cfg.entryScript,
          pythonPath: cfg.pythonPath,
          args,
          timeoutMs: Math.max(cfg.timeoutMs, 180000),
          maxOutputChars: Math.max(cfg.maxOutputChars, 60000),
        });
        const fail = (what, result, lines) => {
          const failure = new Error(L("{0}失败（exit {1}）：{2}", [what, result.exitCode ?? 'null', lines[0] || result.error || L("无输出")]));
          failure.code = result.exitCode === 2 ? 'needs_confirm' : 'apply_update_failed';
          failure.hint = result.exitCode === 2
            ? L("启动器要求确认新模型或缺少模型目录（DEC-001）：确认已导入模型、--chat 指向模型目录后重试。")
            : L("查看作业日志最后几行（常见：模型目录权限、载荷不是最新版、缺少启动器模板）。");
          failure.detail = { exitCode: result.exitCode, tail: lines.slice(-15).join('\n') };
          throw failure;
        };

        // A fresh deployment has no registry yet: --extract turns the shipped
        // launcher templates into launcher-models.json (and remembers chat_dir).
        const registry = path.join(r, 'launcher', 'launcher-models.json');
        let needsExtract = true;
        try {
          const parsed = JSON.parse(fs.readFileSync(registry, 'utf8'));
          needsExtract = !(parsed && parsed.launchers && Object.keys(parsed.launchers).length > 0);
        } catch { needsExtract = true; }
        if (needsExtract) {
          progress({ phase: 'extract', pct: 10, detail: 'bootstrap launcher-models.json' });
          const extracted = await runStep(['--extract', '--chat', chatDir]);
          const extractLines = String(extracted.text || '').split(/\r?\n/).filter((line) => line.trim());
          for (const line of extractLines.slice(-20)) jobLog(line);
          if (!extracted.ok) fail(L("引导启动器注册表（--extract）"), extracted, extractLines);
        }

        progress({ phase: 'update', pct: 40 });
        const result = await runStep([...APPLY_UPDATE_ARGS, '--chat', chatDir]);
        const lines = String(result.text || '').split(/\r?\n/).filter((line) => line.trim());
        for (const line of lines.slice(-40)) jobLog(line);
        if (!result.ok) fail(L("更新启动器 / 生成 models-config.ini "), result, lines);
        progress({ phase: 'done', pct: 99 });
        invalidateStatusCache();
        return {
          ok: true, exitCode: result.exitCode, elapsedMs: result.elapsedMs,
          extracted: needsExtract, chatDir, tail: lines.slice(-15).join('\n'),
        };
      },
    };
    jobs = createJobRunner({ store, handlers: jobHandlers });
    return jobs;
  }

  function pickFields(source, keys) {
    const out = {};
    if (!source || typeof source !== 'object') return out;
    for (const key of keys) {
      const value = source[key];
      if (value !== undefined && value !== null && value !== '') out[key] = value;
    }
    return out;
  }

  /** Validate + permission-gate a setup job, then enqueue it. Plain result, no throw. */
  function submitSetupJob(kind, rawInput) {
    if (!SETUP_JOB_KINDS.includes(kind)) {
      return { ok: false, code: 'job_kind_unknown', error: L("不支持的作业类型：{0}", [kind || L("(空)")]) };
    }
    if (!cfg.allowLauncherWrites) {
      return { ok: false, code: 'write_disabled', error: `allowLauncherWrites=false: refusing to run ${kind}` };
    }
    if (!root()) return { ok: false, code: 'launcher_root_missing', error: L("没有配置部署目录（launcherRoot）") };
    if (kind === 'download-llamacpp') {
      const jobInput = pickFields(rawInput, ['variant', 'build']);
      if (jobInput.variant !== undefined && !['auto', 'cpu', 'cuda'].includes(jobInput.variant)) {
        return { ok: false, code: 'bad_request', error: L("variant 只能是 auto / cpu / cuda") };
      }
      if (jobInput.build !== undefined) jobInput.build = String(jobInput.build);
      return { ok: true, job: ensureJobs().submit(kind, jobInput) };
    }
    if (kind === 'build-llamacpp') {
      const jobInput = pickFields(rawInput, ['sourceDir', 'variant', 'arch', 'jobs', 'buildDir', 'importFrom']);
      if (!jobInput.sourceDir && !jobInput.importFrom) {
        return {
          ok: false, code: 'bad_request',
          error: L("需要 sourceDir（llama.cpp 源码目录）或 importFrom（已有 llama-server.exe 所在目录）"),
        };
      }
      if (jobInput.variant !== undefined && !['cpu', 'cuda'].includes(jobInput.variant)) {
        return { ok: false, code: 'bad_request', error: L("variant 只能是 cpu / cuda") };
      }
      return { ok: true, job: ensureJobs().submit(kind, jobInput) };
    }
    if (kind === 'apply-update') {
      return { ok: true, job: ensureJobs().submit(kind, {}) };
    }
    return { ok: true, job: ensureJobs().submit(kind, { force: rawInput?.force === true }) };
  }

  function jobIdOf(input) {
    if (typeof input === 'string') return input;
    if (input && typeof input === 'object') {
      if (typeof input.id === 'string') return input.id;
      if (input.params && typeof input.params.id === 'string') return input.params.id;
    }
    return '';
  }

  function queryValue(query, key) {
    if (!query) return undefined;
    if (typeof query.get === 'function') return query.get(key) ?? undefined;
    if (typeof query === 'object') return query[key];
    return undefined;
  }

  const listJobs = () => safe(async () => ({
    ok: true,
    jobs: ensureJobs().list().slice().reverse(),
  }));

  const submitJob = (input) => safe(async () => {
    const payload = input && typeof input === 'object' ? input : {};
    const kind = String(payload.kind || '');
    const jobInput = payload.input && typeof payload.input === 'object' ? payload.input : {};
    const result = submitSetupJob(kind, jobInput);
    if (result.ok) log(`job submit kind=${kind} id=${result.job.id}`);
    return result;
  });

  const getJob = (input) => safe(async () => {
    const id = jobIdOf(input);
    if (!id) return { ok: false, code: 'bad_request', error: L("缺少作业 id") };
    if (!JOB_ID_RE.test(id)) return { ok: false, code: 'bad_request', error: L("作业 id 非法") };
    const job = ensureJobs().get(id);
    if (!job) return { ok: false, code: 'not_found', error: L("找不到作业：{0}", [id]) };
    return { ok: true, job };
  });

  const cancelJob = (input) => safe(async () => {
    const id = jobIdOf(input);
    if (!id) return { ok: false, code: 'bad_request', error: L("缺少作业 id") };
    if (!JOB_ID_RE.test(id)) return { ok: false, code: 'bad_request', error: L("作业 id 非法") };
    const result = ensureJobs().cancel(id);
    log(`job cancel id=${id} ok=${result.ok}`);
    return result;
  });

  const getJobLog = (input) => safe(async () => {
    const id = jobIdOf(input);
    if (!id) return { ok: false, code: 'bad_request', error: L("缺少作业 id") };
    if (!JOB_ID_RE.test(id)) return { ok: false, code: 'bad_request', error: L("作业 id 非法") };
    const runner = ensureJobs();
    const job = runner.get(id);
    if (!job) return { ok: false, code: 'not_found', error: L("找不到作业：{0}", [id]) };
    const rawTail = Math.trunc(Number(queryValue(input?.query, 'tail')));
    const tail = Number.isFinite(rawTail) && rawTail > 0 ? Math.min(rawTail, 2000) : 200;
    const logResult = runner.readLog(id, tail);
    return {
      ok: true,
      id,
      state: job.state,
      lines: logResult.ok ? logResult.lines : [],
      total: logResult.total || 0,
      logError: logResult.ok ? null : (logResult.error || 'log unavailable'),
    };
  });

  const getSetupState = () => safe(async () => {
    const r = root();
    const state = await deps.collectSetupState({
      launcherRoot: r,
      userDataDir: userDataDir(),
      routerBase: cfg.routerBase,
      routerPort: cfg.ports.router,
      probePort: deps.probePort,
      getJson: deps.httpGetJson,
      probeContract: r
        ? () => deps.probeLauncherContract({ launcherRoot: r, pythonPath: cfg.pythonPath })
        : undefined,
    });
    return {
      ...state,
      capabilities: { allowLaunch: cfg.allowLaunch, allowLauncherWrites: cfg.allowLauncherWrites },
      profilePath: cfg.profilePath || null,
    };
  });

  const detectSetup = () => safe(async () => {
    const result = await deps.detectEnvironment({ launcherRoot: root(), ports: cfg.ports });
    log(`setup detect recommendation=${result.recommendation?.variant || '-'} warnings=${(result.warnings || []).length}`);
    return result;
  });

  const installLlamaCppJob = (input) => safe(async () => {
    const payload = input && typeof input === 'object' ? input : {};
    const result = submitSetupJob('download-llamacpp', payload);
    if (result.ok) log(`setup install-llamacpp job=${result.job.id}`);
    return result;
  });

  const buildLlamaCppJob = (input) => safe(async () => {
    const payload = input && typeof input === 'object' ? input : {};
    const result = submitSetupJob('build-llamacpp', payload);
    if (result.ok) log(`setup build-llamacpp job=${result.job.id}`);
    return result;
  });

  const installPayloadAction = (input) => safe(async () => {
    const payload = input && typeof input === 'object' ? input : {};
    const r = root();
    if (!r) return { ok: false, code: 'launcher_root_missing', error: L("没有配置部署目录（launcherRoot）") };
    if (payload.apply !== true) {
      const plan = deps.installPayload({ launcherRoot: r, apply: false });
      log(`setup install-payload dry-run ok=${plan.ok} conflicts=${plan.conflicts?.length ?? 0}`);
      return { ...plan, dryRun: true, applied: false };
    }
    const result = submitSetupJob('install-payload', { force: payload.force === true });
    if (result.ok) log(`setup install-payload job=${result.job.id}`);
    return result;
  });

  const profileAppend = (input) => safe(async () => {
    const payload = input && typeof input === 'object' ? input : {};
    const apply = payload.apply === true;
    const profilePath = String(payload.profilePath || cfg.profilePath || '').trim();
    if (!profilePath) {
      return { ok: false, code: 'bad_request', error: L("缺少 profilePath（DSH profile 的 cordis.patch.yml 路径）") };
    }
    if (apply && !cfg.allowLauncherWrites) {
      return { ok: false, code: 'write_disabled', error: 'allowLauncherWrites=false: refusing to modify the DSH profile' };
    }
    const options = { profilePath, apply };
    if (typeof payload.expectedSha === 'string' && payload.expectedSha) options.expectedSha = payload.expectedSha;
    const result = deps.appendProfilePatch(options);
    log(`setup profile-append apply=${apply} ok=${result.ok}`);
    return result;
  });

  const importModelAction = (input) => safe(async () => {
    const payload = input && typeof input === 'object' ? input : {};
    const r = root();
    if (!r) return { ok: false, code: 'launcher_root_missing', error: L("没有配置部署目录（launcherRoot）") };
    const source = typeof payload.source === 'string' ? payload.source.trim() : '';
    if (!source) return { ok: false, code: 'bad_request', error: L("缺少 source（GGUF 文件或包含它的目录）") };
    const explicitChatDir = typeof payload.chatDir === 'string' ? payload.chatDir.trim() : '';
    const chatDir = explicitChatDir || deps.readChatDir(r);
    if (payload.plan === true) {
      return deps.planModelImport({ source, chatDir });
    }
    if (!cfg.allowLauncherWrites) {
      return { ok: false, code: 'write_disabled', error: 'allowLauncherWrites=false: refusing to copy a model into the deployment folder' };
    }
    const result = deps.importModel({ source, chatDir });
    log(`setup import-model source=${path.basename(source)} ok=${result.ok}`);
    return result;
  });

  const startRouter = (input) => safe(async () => {
    if (!cfg.allowLaunch) return { ok: false, code: 'launch_disabled', error: 'allowLaunch=false: refusing to start the Router' };
    const r = root();
    if (!r) return { ok: false, code: 'launcher_root_missing', error: L("没有配置部署目录（launcherRoot）") };
    const payload = input && typeof input === 'object' ? input : {};
    const port = payload.port === undefined ? cfg.ports.router : Math.trunc(Number(payload.port));
    if (!(port > 0 && port < 65536)) return { ok: false, code: 'bad_port', error: L("端口无效：{0}", [payload.port]) };
    const host = payload.host === undefined ? '127.0.0.1' : String(payload.host);
    if (!['127.0.0.1', 'localhost', '::1'].includes(host)) {
      return { ok: false, code: 'bad_request', error: L("Router 只允许绑定回环地址（127.0.0.1 / localhost / ::1）") };
    }
    const hostForUrl = host === 'localhost' ? '127.0.0.1' : (host.includes(':') ? `[${host}]` : host);
    const baseUrl = `http://${hostForUrl}:${port}`;
    // A healthy router already on the port is reused instead of failing with port_busy.
    const health = await deps.httpGetJson(`${baseUrl}/health`, { timeoutMs: 1500 });
    if (health.ok && (health.json?.status === undefined || health.json?.status === 'ok')) {
      return {
        ok: true, reused: true, alreadyRunning: true, pid: null, port, host, baseUrl,
        startedAt: null, health: { ok: true, status: health.status },
      };
    }
    const result = await deps.startManagedRouter(
      { launcherRoot: r, port, host, userDataDir: userDataDir() },
      { probePort: deps.probePort, waitHealth: deps.waitHealth, killTree: deps.killTree },
    );
    log(`setup start-router port=${port} ok=${result.ok}`);
    if (result.ok) invalidateStatusCache();
    return result;
  });

  // ------------------------------------------------------------- metrics (T08–T10)

  let metricsStore = null;

  function ensureMetrics() {
    if (!metricsStore) metricsStore = createMetricsStore({ file: path.join(userDataDir(), 'metrics.jsonl') });
    return metricsStore;
  }

  const hwPromises = new Map();

  function hwInfo() {
    const lang = currentLang();
    if (!hwPromises.has(lang)) {
      hwPromises.set(lang, Promise.resolve()
        .then(() => deps.detectEnvironment({ launcherRoot: root(), ports: {} }))
        .catch(() => null));
    }
    return hwPromises.get(lang);
  }

  /** After a real smoke request: collect the live picture and store one record. */
  async function recordSmokeMetrics(result, payload) {
    try {
      const base = typeof payload.routerBase === 'string' && payload.routerBase.trim()
        ? payload.routerBase.trim().replace(/\/+$/, '')
        : cfg.routerBase;
      const key = await resolveRouterKey();
      const live = await deps.collectLiveMetrics({ routerBase: base, apiKey: key.value, timeoutMs: 4000 });
      const system = await deps.probeSystemUsage({ timeoutMs: 4000 });
      if (system) live.system = system;
      const hw = await hwInfo();
      let overrides = null;
      if (root()) {
        overrides = deps.readOverridesTuning({
          launcherRoot: root(),
          model: result.model,
          nCpuMoe: live && live.params ? live.params['n-cpu-moe'] : null,
        });
      }
      const record = deps.buildMetricsRecord({
        live,
        timings: result.timings,
        usage: result.usage,
        model: result.model,
        hw: hw || null,
        overrides,
        source: payload.source,
        note: payload.note,
        negative: payload.negative === true,
      });
      const stored = ensureMetrics().append(record);
      return { ok: true, record: stored.record, bytes: stored.bytes };
    } catch (error) {
      log(`metrics record failed error=${String(error?.message ?? error)}`);
      return { ok: false, error: String(error?.message ?? error) };
    }
  }

  const getMetrics = (input) => safe(async () => {
    const query = input && typeof input === 'object' ? input.query : null;
    const modelRaw = queryValue(query, 'model');
    const model = modelRaw ? String(modelRaw) : '';
    const rawLimit = Number(queryValue(query, 'limit'));
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.trunc(rawLimit), 2000) : 200;
    const store = ensureMetrics();
    const records = store.list({ model: model || undefined, limit });
    const summary = store.summary();
    const key = await resolveRouterKey();
    const live = await deps.collectLiveMetrics({ routerBase: cfg.routerBase, apiKey: key.value, timeoutMs: 3000 });
    let overrides = null;
    if (root()) {
      const activeModel = (live && live.props && live.props.model_alias)
        || (live && live.model && live.model.activeId)
        || model
        || null;
      const nCpuMoe = live && live.params && live.params['n-cpu-moe'] !== undefined ? live.params['n-cpu-moe'] : null;
      const found = deps.readOverridesTuning({ launcherRoot: root(), model: activeModel, nCpuMoe });
      if (found && found.ok === true && found.found === true) {
        overrides = { measured: found.measured, matchedTps: found.matchedTps };
      }
    }
    return {
      ok: true,
      generatedAt: new Date().toISOString(),
      live: { ...live, overrides },
      records,
      summary,
    };
  });

  const compareMetricsAction = (input) => safe(async () => {
    const payload = input && typeof input === 'object' ? input : {};
    const view = payload.view === undefined || payload.view === null || payload.view === '' ? 'params' : String(payload.view);
    if (!['params', 'model', 'build'].includes(view)) {
      return { ok: false, code: 'bad_request', error: 'view must be params | model | build' };
    }
    const model = typeof payload.model === 'string' && payload.model.trim() ? payload.model.trim() : undefined;
    const records = ensureMetrics().list({ model: view === 'model' ? undefined : model, limit: 5000 });
    const result = deps.compareMetrics(records, { view, model, aKey: payload.aKey, bKey: payload.bKey });
    log(`metrics compare view=${view} ok=${result.ok}`);
    return result;
  });

  const getI18n = (input) => safe(async () => {
    const params = input && typeof input === 'object' && input.params && typeof input.params === 'object' ? input.params : {};
    const raw = params.lang !== undefined ? params.lang : (input && typeof input === 'object' ? input.lang : '');
    const result = deps.readLocale(raw);
    if (result && result.ok === true) log(`setup i18n lang=${result.lang} keys=${result.count}`);
    return result;
  });

  const runSmokeTest = (input) => safe(async () => {
    if (!cfg.allowLaunch) return { ok: false, code: 'launch_disabled', error: 'allowLaunch=false: refusing to run the inference smoke test' };
    const payload = input && typeof input === 'object' ? input : {};
    const base = smokeRouterBase(payload.routerBase);
    if (!base) {
      return {
        ok: false, code: 'bad_request',
        error: L("routerBase 只允许回环 http 地址（127.0.0.1 / localhost / ::1）"),
      };
    }
    const key = await resolveRouterKey();
    const result = await deps.runInferenceSmoke({
      routerBase: base,
      model: typeof payload.model === 'string' && payload.model.trim() ? payload.model.trim() : undefined,
      apiKey: key.value,
      timeoutMs: Math.max(cfg.timeoutMs, 120000),
    });
    log(`setup smoke ok=${result.ok} model=${result.model ?? '-'} ms=${result.elapsedMs ?? '-'}`);
    if (result.ok) {
      writeRecord('smoke.json', {
        ok: true,
        model: result.model,
        reply: result.reply,
        elapsedMs: result.elapsedMs ?? null,
        at: new Date().toISOString(),
      });
      const recorded = await recordSmokeMetrics(result, { ...payload, routerBase: base });
      const metrics = recorded.ok
        ? {
          recorded: true,
          ts: recorded.record.ts,
          model: recorded.record.model,
          paramsHash: recorded.record.paramsHash,
          values: recorded.record.metrics,
        }
        : { recorded: false, error: recorded.error };
      return { ...result, metrics };
    }
    return result;
  });

  return {
    config: cfg,
    capabilities: capabilities(),
    actionState,
    actionStatus,
    paramStatus,
    summarizeStatus,
    handlers: {
      getStatus,
      runAction,
      getLogs,
      getInventory,
      getIni,
      getDoc,
      planParam,
      applyParam,
      getLaunchMenu,
      launchChoice,
      routerModels,
      routerLoad,
      routerUnload,
      routerWake,
      routerKnobs,
      planRouterKnob: planRouterKnobHandler,
      applyRouterKnob: applyRouterKnobHandler,
      getPortOwners,
      stopService,
      listJobs,
      submitJob,
      getJob,
      cancelJob,
      getJobLog,
      getSetupState,
      detectSetup,
      installLlamaCppJob,
      buildLlamaCppJob,
      installPayloadAction,
      profileAppend,
      importModelAction,
      startRouter,
      runSmokeTest,
      getI18n,
      getMetrics,
      compareMetricsAction,
    },
  };
}
