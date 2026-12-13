/**
 * Route registry: the single declarative list of HTTP endpoints the core
 * serves. Adapters (DSH, standalone) only translate transport concerns; the
 * set of routes and their guards lives here so both hosts cannot drift.
 *
 * `guard` selects the policy wrapper an adapter must apply:
 *   read   - same-origin only
 *   action - same-origin + `x-dsh-llamacpp: 1` header, action failure codes
 *   param  - same-origin + header, parameter failure codes
 *
 * `handler` names a method on the object returned by `createCore()`.
 */

export const ROUTE_SPECS = [
  { id: 'status', method: 'GET', path: '/api/dsh-llamacpp/status', guard: 'read', handler: 'getStatus' },
  { id: 'run', method: 'POST', path: '/api/dsh-llamacpp/run', guard: 'action', handler: 'runAction' },
  { id: 'logs', method: 'GET', path: '/api/dsh-llamacpp/logs', guard: 'read', handler: 'getLogs' },
  { id: 'inventory', method: 'GET', path: '/api/dsh-llamacpp/inventory', guard: 'read', handler: 'getInventory' },
  { id: 'ini', method: 'GET', path: '/api/dsh-llamacpp/ini', guard: 'read', handler: 'getIni' },
  { id: 'docs', method: 'GET', path: '/api/dsh-llamacpp/docs', guard: 'read', handler: 'getDoc' },
  { id: 'param-plan', method: 'POST', path: '/api/dsh-llamacpp/param/plan', guard: 'param', handler: 'planParam' },
  { id: 'param-apply', method: 'POST', path: '/api/dsh-llamacpp/param/apply', guard: 'param', handler: 'applyParam' },
  { id: 'launch-menu', method: 'GET', path: '/api/dsh-llamacpp/launch-menu', guard: 'read', handler: 'getLaunchMenu' },
  { id: 'launch-choice', method: 'POST', path: '/api/dsh-llamacpp/launch-choice', guard: 'action', handler: 'launchChoice' },
  { id: 'router-models', method: 'GET', path: '/api/dsh-llamacpp/router-models', guard: 'read', handler: 'routerModels' },
  { id: 'router-load', method: 'POST', path: '/api/dsh-llamacpp/router/load', guard: 'action', handler: 'routerLoad' },
  { id: 'router-unload', method: 'POST', path: '/api/dsh-llamacpp/router/unload', guard: 'action', handler: 'routerUnload' },
  { id: 'router-wake', method: 'POST', path: '/api/dsh-llamacpp/router/wake', guard: 'action', handler: 'routerWake' },
  { id: 'router-knob', method: 'GET', path: '/api/dsh-llamacpp/router-knob', guard: 'read', handler: 'routerKnobs' },
  { id: 'router-knob-plan', method: 'POST', path: '/api/dsh-llamacpp/router-knob/plan', guard: 'action', handler: 'planRouterKnob' },
  { id: 'router-knob-apply', method: 'POST', path: '/api/dsh-llamacpp/router-knob/apply', guard: 'action', handler: 'applyRouterKnob' },
  { id: 'port-owners', method: 'GET', path: '/api/dsh-llamacpp/port-owners', guard: 'read', handler: 'getPortOwners' },
  { id: 'service-stop', method: 'POST', path: '/api/dsh-llamacpp/service/stop', guard: 'action', handler: 'stopService' },
];

/** Failure code -> HTTP status for `action` guards. */
export function actionStatus(code) {
  const value = String(code || '');
  if (['launch_disabled', 'write_disabled', 'stop_not_verified', 'key_missing', 'auth_failed'].includes(value)) return 403;
  if (['bad_request', 'bad_port', 'choice_invalid', 'target_not_interactive', 'target_unknown',
    'model_required', 'launcher_root_missing', 'registry_missing', 'bat_missing',
    'write_failed', 'command_failed', 'key_unknown', 'not_integer', 'invalid_value'].includes(value)) return 400;
  if (value === 'model_not_found') return 404;
  if (value === 'router_rejected' || value === 'out_of_range') return 409;
  if (['router_unreachable', 'router_error', 'stop_failed', 'owner_query_failed', 'launch_failed', 'wrapper_write_failed'].includes(value)) return 502;
  return 400;
}

/** Failure code -> HTTP status for `param` guards. */
export function paramStatus(code) {
  return ['write_disabled', 'token_required', 'token_expired', 'token_mismatch', 'file_changed']
    .includes(String(code || '')) ? 403 : 400;
}
