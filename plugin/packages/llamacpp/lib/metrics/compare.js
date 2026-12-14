/**
 * Metrics comparison engine (T10).
 *
 * Default view compares the same model across different parameter sets
 * (paramsHash). Two explicit views switch to cross-model and cross-build
 * groups. A metric that one side never recorded stays missing with the side
 * named; it is never replaced by a guessed number. Regressions (and records
 * already flagged negative) are marked so a bad tuning attempt is visible.
 */

const VIEW_DIMENSIONS = {
  params: 'paramsHash',
  model: 'model',
  build: 'build',
};

const METRIC_SPECS = [
  { name: 'decodeTps', higherIsBetter: true },
  { name: 'prefillTps', higherIsBetter: true },
  { name: 'vramMiB', higherIsBetter: false },
  { name: 'commitGiB', higherIsBetter: false },
  { name: 'draftAcceptance', higherIsBetter: true },
];

function round(value, digits = 3) {
  if (!Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function toFinite(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function normalizeRecord(record) {
  const source = record && typeof record === 'object' ? record : {};
  const metrics = source.metrics && typeof source.metrics === 'object' ? source.metrics : {};
  return {
    ts: String(source.ts || ''),
    model: source.model ? String(source.model) : 'unknown',
    paramsHash: source.paramsHash ? String(source.paramsHash) : null,
    build: source.build ? String(source.build) : null,
    ctx: toFinite(source.ctx),
    kv: source.kv ?? null,
    nCpuMoe: toFinite(source.nCpuMoe),
    mtp: source.mtp ?? null,
    metrics: {
      decodeTps: toFinite(metrics.decodeTps),
      prefillTps: toFinite(metrics.prefillTps),
      vramMiB: toFinite(metrics.vramMiB),
      commitGiB: toFinite(metrics.commitGiB),
      draftAcceptance: toFinite(metrics.draftAcceptance),
    },
    source: source.source ?? null,
    note: source.note ?? '',
    negative: source.negative === true,
    measured: source.measured ?? null,
  };
}

function publicRecord(record) {
  return {
    ts: record.ts,
    model: record.model,
    paramsHash: record.paramsHash,
    build: record.build,
    ctx: record.ctx,
    kv: record.kv,
    nCpuMoe: record.nCpuMoe,
    mtp: record.mtp,
    metrics: record.metrics,
    source: record.source,
    note: record.note,
    negative: record.negative,
    measured: record.measured,
  };
}

function latestFirst(records) {
  return records.slice().sort((a, b) => {
    const byTs = String(b.ts).localeCompare(String(a.ts));
    return byTs;
  });
}

function buildPair(a, b) {
  const diffs = {};
  const missing = [];
  const flags = [];
  for (const spec of METRIC_SPECS) {
    const aVal = a.latest.metrics[spec.name];
    const bVal = b.latest.metrics[spec.name];
    const sides = [];
    if (aVal === null) sides.push('a');
    if (bVal === null) sides.push('b');
    if (sides.length) {
      diffs[spec.name] = {
        metric: spec.name,
        a: aVal,
        b: bVal,
        delta: null,
        pct: null,
        direction: 'unknown',
        better: null,
        regressed: false,
        missing: sides,
      };
      missing.push({ metric: spec.name, sides });
      continue;
    }
    const delta = round(aVal - bVal);
    const pct = bVal !== 0 ? round((delta / Math.abs(bVal)) * 100, 2) : null;
    const direction = delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat';
    const better = delta === 0 ? null : ((delta > 0) === spec.higherIsBetter);
    const regressed = better === false;
    diffs[spec.name] = {
      metric: spec.name,
      a: aVal,
      b: bVal,
      delta,
      pct,
      direction,
      better,
      regressed,
    };
    if (regressed) flags.push({ metric: spec.name, direction, delta, pct, reason: 'regressed' });
  }
  if (a.latest.negative) flags.push({ metric: 'record', side: 'a', reason: 'record marked negative' });
  if (b.latest.negative) flags.push({ metric: 'record', side: 'b', reason: 'record marked negative' });
  return {
    a: { key: a.key, count: a.count, record: publicRecord(a.latest) },
    b: { key: b.key, count: b.count, record: publicRecord(b.latest) },
    diffs,
    missing,
    flags,
    negative: flags.length > 0,
  };
}

/**
 * @param {object[]} records
 * @param {{ view?: 'params'|'model'|'build', model?: string, aKey?: string, bKey?: string }} [options]
 */
export function compareMetrics(records, options = {}) {
  const view = VIEW_DIMENSIONS[options.view] ? options.view : 'params';
  const dimension = VIEW_DIMENSIONS[view];
  const list = latestFirst((Array.isArray(records) ? records : []).map(normalizeRecord));
  if (!list.length) {
    return { ok: true, view, dimension, model: options.model || null, groups: [], pair: null, negative: false, note: 'no_records' };
  }

  let model = options.model ? String(options.model) : null;
  let scoped = list;
  if (view === 'params' || view === 'build') {
    if (!model) model = list[0].model;
    scoped = list.filter((record) => record.model === model);
    if (!scoped.length) {
      return { ok: true, view, dimension, model, groups: [], pair: null, negative: false, note: 'no_records_for_model' };
    }
  }

  const map = new Map();
  for (const record of scoped) {
    const key = record[dimension] || 'unknown';
    if (!map.has(key)) map.set(key, { key, count: 0, latest: record });
    map.get(key).count += 1;
  }
  const groups = [...map.values()].sort((a, b) => String(b.latest.ts).localeCompare(String(a.latest.ts)));

  let a = null;
  let b = null;
  if (options.aKey !== undefined) {
    a = groups.find((group) => group.key === String(options.aKey)) || null;
    if (!a) return { ok: false, code: 'bad_request', error: `no ${dimension} group for aKey: ${options.aKey}` };
  }
  if (options.bKey !== undefined) {
    b = groups.find((group) => group.key === String(options.bKey)) || null;
    if (!b) return { ok: false, code: 'bad_request', error: `no ${dimension} group for bKey: ${options.bKey}` };
  }
  if (!a) a = groups[0];
  if (!b) b = groups.find((group) => group !== a) || null;
  if (a && b && a === b) b = groups.find((group) => group !== a) || null;

  const pair = a && b ? buildPair(a, b) : null;
  return {
    ok: true,
    view,
    dimension,
    model: view === 'model' ? null : model,
    groups: groups.map((group) => ({ key: group.key, count: group.count, latest: publicRecord(group.latest) })),
    pair,
    negative: pair ? pair.negative : false,
    note: pair ? undefined : 'need_at_least_two_groups',
  };
}
