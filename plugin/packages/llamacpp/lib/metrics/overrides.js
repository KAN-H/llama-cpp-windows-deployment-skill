/**
 * Read-only association with `preset-overrides.json` (T09).
 *
 * The launcher owns this file; the metrics layer only reads `tuning.measured`
 * to link a record to the measured t/s point for the same n-cpu-moe value.
 * Nothing here ever writes to preset-overrides.json.
 */
import fs from 'node:fs';
import path from 'node:path';

function modelEntryFor(models, model) {
  const wanted = String(model || '').trim();
  if (!wanted) return null;
  if (Object.prototype.hasOwnProperty.call(models, wanted)) return { key: wanted, entry: models[wanted] };
  const lower = wanted.toLowerCase();
  for (const [key, entry] of Object.entries(models)) {
    if (!entry || typeof entry !== 'object') continue;
    if (key.toLowerCase() === lower) return { key, entry };
    const id = typeof entry.id === 'string' ? entry.id : '';
    if (id && id.toLowerCase() === lower) return { key, entry };
    const aliases = Array.isArray(entry.alias) ? entry.alias : (typeof entry.alias === 'string' ? [entry.alias] : []);
    if (aliases.some((alias) => String(alias).toLowerCase() === lower)) return { key, entry };
  }
  return null;
}

/** Pick the measured t/s for `nCpuMoe` (or the best point when unknown). */
export function matchMeasuredTps(measured, nCpuMoe) {
  if (!Array.isArray(measured) || !measured.length) return null;
  const wanted = Number(nCpuMoe);
  const finiteMoe = nCpuMoe !== null && nCpuMoe !== undefined && Number.isFinite(wanted);
  if (finiteMoe) {
    let match = null;
    for (const point of measured) {
      if (!point || typeof point !== 'object') continue;
      if (Number(point['n-cpu-moe']) !== wanted) continue;
      const tps = Number(point.tps);
      if (Number.isFinite(tps)) match = tps;
    }
    if (match !== null) return match;
  }
  let best = null;
  for (const point of measured) {
    const tps = Number(point?.tps);
    if (!Number.isFinite(tps)) continue;
    if (best === null || tps > best) best = tps;
  }
  return best;
}

/**
 * @param {{ launcherRoot?: string, overridesPath?: string, model?: string, nCpuMoe?: number }} [options]
 * @returns {{ ok: boolean, found: boolean, path: string|null, modelKey?: string, measured: object[], matchedTps: number|null, error?: string }}
 */
export function readOverridesTuning(options = {}) {
  const { launcherRoot = '', overridesPath = '', model = '', nCpuMoe = null } = options;
  const file = overridesPath || (launcherRoot ? path.join(launcherRoot, 'launcher', 'preset-overrides.json') : '');
  if (!file) return { ok: true, found: false, path: null, measured: [], matchedTps: null };
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    return { ok: false, found: false, path: file, measured: [], matchedTps: null, error: String(error?.code || error?.message || error) };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, found: false, path: file, measured: [], matchedTps: null, error: 'invalid JSON' };
  }
  const models = parsed && typeof parsed === 'object' && parsed.models && typeof parsed.models === 'object' ? parsed.models : null;
  if (!models) return { ok: true, found: false, path: file, measured: [], matchedTps: null };
  const hit = modelEntryFor(models, model);
  if (!hit) return { ok: true, found: false, path: file, measured: [], matchedTps: null };
  const entry = hit.entry && typeof hit.entry === 'object' ? hit.entry : {};
  const rawMeasured = entry.tuning && Array.isArray(entry.tuning.measured) ? entry.tuning.measured : [];
  const measured = rawMeasured.filter((point) => point && typeof point === 'object');
  const nFromParams = entry.params && typeof entry.params === 'object' ? entry.params['n-cpu-moe'] : null;
  const wantedMoe = nCpuMoe !== null && nCpuMoe !== undefined && Number.isFinite(Number(nCpuMoe)) ? Number(nCpuMoe) : nFromParams;
  return {
    ok: true,
    found: true,
    path: file,
    modelKey: hit.key,
    measured,
    matchedTps: matchMeasuredTps(measured, wantedMoe),
  };
}
