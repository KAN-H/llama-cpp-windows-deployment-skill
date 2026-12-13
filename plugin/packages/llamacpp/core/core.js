/**
 * Core: the host-agnostic heart of the plugin.
 *
 * Everything here runs with no DSH context, no web server and no running
 * llama-server. Hosts (DSH adapter, standalone server) only translate
 * transport: they mount `handlers` on their router and apply the guard named
 * by each `ROUTE_SPECS` entry. That is what lets one implementation serve the
 * DSH panel and the standalone Web UI without a second copy of the logic.
 *
 * `services` is the seam to the outside world: probing, running the launcher
 * CLI, reading files. Tests inject fakes; production injects the real ones.
 */
import { normalizeConfig } from './config.js';
import { ROUTE_SPECS } from './routes/registry.js';

/**
 * Capability payload the panel renders. Only facts the core can vouch for:
 * switches come from config, targets from the fixed launch table.
 */
function capabilities(cfg) {
  const targets = [
    { key: 'router', port: cfg.ports.router, label: 'Router', interactive: false },
    { key: 'gemma4', port: cfg.ports.gemma4, label: 'Gemma4', interactive: true },
    { key: 'qwen', port: cfg.ports.qwen, label: 'Qwen', interactive: true },
    { key: 'cpu', port: cfg.ports.cpu, label: 'CPU', interactive: true },
    { key: 'embed', port: cfg.ports.embed, label: 'Embedding', interactive: false },
  ];
  return {
    allowLaunch: cfg.allowLaunch,
    allowLauncherWrites: cfg.allowLauncherWrites,
    paramWrites: cfg.allowLauncherWrites,
    launchTargets: targets,
    router: { manage: cfg.allowLaunch, base: cfg.routerBase, keyEnv: cfg.routerApiKeyEnv },
    stop: { enabled: cfg.allowLaunch },
    routes: ROUTE_SPECS.map((r) => ({ id: r.id, method: r.method, path: r.path })),
  };
}

/**
 * @param {{ config?: object, services?: object }} [options]
 * @returns {{ config: object, capabilities: object, handlers: Record<string, Function> }}
 */
export function createCore(options = {}) {
  const cfg = normalizeConfig(options.config);
  const services = options.services && typeof options.services === 'object' ? options.services : {};

  /** Uniform failure: handlers resolve rather than reject, so adapters stay thin. */
  async function safe(run) {
    try {
      return await run();
    } catch (error) {
      return { ok: false, error: String(error?.message ?? error) };
    }
  }

  async function getStatus() {
    return safe(async () => {
      if (typeof services.probe !== 'function') {
        return { ok: false, error: 'status probe is not wired (services.probe missing)' };
      }
      const status = await services.probe(cfg);
      return { ok: true, status: { ...status, capabilities: capabilities(cfg) } };
    });
  }

  return {
    config: cfg,
    capabilities: capabilities(cfg),
    handlers: { getStatus },
  };
}
