/**
 * Package entry: the DSH half.
 *
 * Loads the host-agnostic core, projects it into model tools, and mounts the
 * same handlers on the host web server for the panel. Capability switches are
 * read by the core, never here, so a tool and a route cannot disagree about
 * whether an action is allowed.
 *
 * There is intentionally no `Config` export: the core normalizes and clamps
 * everything, and a schema built from a sibling checkout's vendor directory
 * (as the previous implementation did) breaks as soon as the package is
 * installed from a registry.
 */
import { createCore } from './core/core.js';
import { mountDshRoutes } from './core/adapters/dsh.js';
import { summarizeStatus } from './lib/probe.js';
import { createBundledSkillProvider } from './lib/skill-provider.js';

export const name = 'llamacpp';

/** Only tools are a hard dependency; the web server is taken softly. */
export const inject = ['tools'];

const text = (value) => ({ type: 'text', text: String(value) });

/** Never let a value serialized as `{ type: 'undefined' }` reach a model. */
function stripUndefined(value) {
  if (Array.isArray(value)) return value.map(stripUndefined);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const key of Object.keys(value)) {
    if (value[key] === undefined) continue;
    out[key] = stripUndefined(value[key]);
  }
  return out;
}

/** Uniform tool wrapper: default output renderer and a resolving execute. */
function define(tool) {
  if (!tool.output) {
    tool.output = {
      schema: { type: 'object', additionalProperties: true },
      render(_args, value) { return text(JSON.stringify(value, null, 2)); },
    };
  }
  const run = tool.execute;
  tool.execute = async (...callArgs) => {
    try {
      return stripUndefined(await run.apply(tool, callArgs));
    } catch (error) {
      return { ok: false, error: String(error?.message ?? error) };
    }
  };
  return tool;
}

export function apply(ctx, config) {
  const credentials = typeof ctx.get === 'function' ? ctx.get('credentials') : undefined;
  const core = createCore({ config, services: { credentials } });

  ctx.tools.register(define({
    name: 'llamacpp_status',
    description: 'Read-only: llama.cpp launcher ports (each row carries `available` = the launch script exists), '
      + 'the router /health probe, the optional shim status, and the capability switches. Does not read the API key.',
    parameters: { type: 'object', properties: {} },
    async execute() {
      const result = await core.handlers.getStatus();
      if (!result.ok) return result;
      return { ok: true, status: result.status, summary: summarizeStatus(result.status) };
    },
    isConcurrencySafe: () => true,
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(_args, value) {
        if (value?.ok === false) return text(`Read failed: ${value.error}`);
        return text(`${value.summary}\n\n${JSON.stringify(value.status, null, 2)}`);
      },
    },
  }));

  for (const [toolName, action] of [
    ['llamacpp_diagnose', 'diagnose'],
    ['llamacpp_audit', 'audit'],
    ['llamacpp_guide', 'guide'],
    ['llamacpp_params', 'params-preview'],
  ]) {
    ctx.tools.register(define({
      name: toolName,
      description: `Read-only: runs the launcher's \`llama_hub.py --${action}\` and returns the redacted output.`,
      parameters: { type: 'object', properties: {} },
      async execute() {
        const result = await core.handlers.runAction({ action });
        return result.ok ? result.result : result;
      },
      isConcurrencySafe: () => action === 'guide',
      output: {
        schema: { type: 'object', additionalProperties: true },
        render(_args, value) {
          if (value?.ok === false && !value.text) return text(`${value.title ?? action}: ${value.error}`);
          return text(`${value.title ?? action} (${value.elapsedMs}ms) ${value.verdict}\n\n${value.text || '(no output)'}`);
        },
      },
    }));
  }

  ctx.tools.register(define({
    name: 'llamacpp_update',
    description: 'Runs the launcher "update model list / sync launchers" entry. '
      + 'Defaults to a preview (`--check`, writes nothing); `apply: true` runs `--fix-moe --yes` '
      + 'and requires allowLauncherWrites.',
    parameters: {
      type: 'object',
      properties: { apply: { type: 'boolean', description: 'true = write (default false, preview only)' } },
    },
    async execute(args) {
      const action = args && args.apply === true ? 'apply' : 'check';
      const result = await core.handlers.runAction({ action });
      if (!result.ok) return result;
      return args && args.apply === true
        ? result.result
        : { ...result.result, hint: 'To write for real: llamacpp_update {apply: true} (needs allowLauncherWrites).' };
    },
    isConcurrencySafe: () => false,
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(_args, value) {
        if (value?.ok === false && value.error) return text(`${value.title ?? 'update'}: ${value.error}`);
        return text(`${value.title ?? 'update'} (${value.elapsedMs}ms) ${value.verdict}\n\n${value.text || '(no output)'}`);
      },
    },
  }));

  // Registered only when enabled: with the switch off there is no entry point at all.
  if (core.config.allowLaunch) {
    ctx.tools.register(define({
      name: 'llamacpp_launch',
      description: 'Starts a llama.cpp service in a new console window (same mechanism as llama-hub.bat). '
        + 'The window owns the process: closing it stops the service. Requires allowLaunch.',
      parameters: {
        type: 'object',
        properties: {
          target: {
            type: 'string',
            enum: core.capabilities.launchTargets.map((t) => t.key),
            description: 'router | gemma4 | qwen | cpu | embed',
          },
        },
        required: ['target'],
      },
      async execute(args) {
        const result = await core.handlers.runAction({ action: `launch:${String(args?.target ?? '')}` });
        return result.ok ? result.result : result;
      },
      isConcurrencySafe: () => false,
      output: {
        schema: { type: 'object', additionalProperties: true },
        render(_args, value) {
          if (!value?.ok) return text(`Launch failed: ${value.error}`);
          return text(`Started ${value.target} (port ${value.port})\nScript: ${value.bat}\n${value.note ?? ''}`);
        },
      },
    }));
  }

  // Soft dependency: profiles without a skills service still get the panel.
  ctx.inject(['skills'], (skillCtx) => {
    skillCtx.effect(() => {
      const skills = skillCtx.skills || (typeof skillCtx.get === 'function' ? skillCtx.get('skills') : undefined);
      if (typeof skills?.registerProvider !== 'function') return undefined;
      const { provider } = createBundledSkillProvider();
      const dispose = skills.registerProvider(() => provider);
      return () => {
        if (typeof dispose === 'function') dispose();
      };
    }, 'dsh-llamacpp: bundled skill');
  });

  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(() => {
      const disposers = mountDshRoutes(webCtx, core);
      return () => {
        for (const dispose of disposers) {
          try { dispose(); } catch { /* ignore */ }
        }
      };
    }, 'dsh-llamacpp: web routes');
  });
}
