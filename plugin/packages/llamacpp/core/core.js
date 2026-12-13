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
import path from 'node:path';

import { normalizeConfig } from './config.js';
import { ROUTE_SPECS, actionStatus, paramStatus } from './routes/registry.js';
import { BOUNDARIES, CAPABILITY_NOTES, FLAG_MAP, MENU_MAP } from '../lib/capabilities.js';
import {
  LAUNCH_TARGETS, READ_ACTIONS, TARGET_META, WRITE_ACTIONS,
  describeExit, incompatibleLauncherOption, launchLauncher, openWithShell, resolveLauncherRoot,
  runHubCommand, targetAvailable,
} from '../lib/launcher.js';
import { createLogger, tailLines } from '../lib/log.js';
import { launchWithChoice, readLaunchMenus } from '../lib/menus.js';
import { applyParamAndRebuild, applyParamChange, planParamChange } from '../lib/params.js';
import { collectStatus, summarizeStatus } from '../lib/probe.js';
import { listPortOwners, stopPortService } from '../lib/procs.js';
import { readDoc, readFreshness, readIni, readInventory } from '../lib/readers.js';
import { listRouterModels, loadRouterModel, unloadRouterModel, wakeRouterModel } from '../lib/router.js';
import { applyRouterKnob, planRouterKnob, readRouterKnobs } from '../lib/router-knobs.js';

const STATUS_CACHE_MS = 1500;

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
    ...given,
  };

  const rootInfo = () => deps.resolveLauncherRoot(cfg.launcherRoot);
  const root = () => rootInfo().root;

  let cache = { at: 0, payload: null };
  let pending = null;
  let applyChain = Promise.resolve();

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
    return {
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
    };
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
    const data = spec.json ? parseJsonOutput(result.text) : undefined;
    return {
      type: 'command',
      action,
      title: spec.title,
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

  async function runWriteAction(action) {
    const spec = WRITE_ACTIONS[action];
    if (!spec) throw new Error(`unsupported write action: ${action}`);
    if (!cfg.allowLauncherWrites) {
      return {
        type: 'refused', action, ok: false,
        error: 'allowLauncherWrites=false: refusing to write the launcher repo',
      };
    }
    const result = await deps.runHubCommand({
      root: root(),
      entryScript: cfg.entryScript,
      pythonPath: cfg.pythonPath,
      args: spec.args,
      timeoutMs: Math.max(cfg.timeoutMs, 120000),
      maxOutputChars: cfg.maxOutputChars,
    });
    const verdict = result.error ? result.error : describeExit(spec.kind, { ...result, timeoutMs: cfg.timeoutMs });
    log(`write action=${action} exit=${result.exitCode} ms=${result.elapsedMs}`);
    return {
      type: 'command',
      action,
      title: spec.title,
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
      const now = Date.now();
      if (cache.payload && now - cache.at < STATUS_CACHE_MS) {
        return { ok: true, status: { ...cache.payload, capabilities: capabilities() } };
      }
      if (!pending) {
        const probe = typeof given.probe === 'function' ? given.probe : (c) => deps.collectStatus(c);
        pending = (async () => ({ ...(await probe(cfg)), params: paramsFreshness() }))();
      }
      try {
        const payload = await pending;
        cache = { at: Date.now(), payload };
        return { ok: true, status: { ...payload, capabilities: capabilities() } };
      } finally {
        pending = null;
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
      if (WRITE_ACTIONS[action]) return { ok: true, result: await runWriteAction(action) };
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
    const own = deps.tailLines(cfg.logPath, 120);
    files.push({
      id: 'plugin', label: 'plugin log', path: cfg.logPath,
      exists: own.exists, bytes: own.bytes, lines: own.lines, error: own.error,
    });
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
    cache = { at: 0, payload: null };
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
      if (result.ok) cache = { at: 0, payload: null };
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
    },
  };
}
