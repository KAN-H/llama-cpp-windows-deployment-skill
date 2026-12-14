/**
 * Prometheus text parser for llama-server `/metrics` (T08).
 *
 * llama.cpp emits names like `llamacpp:prompt_tokens_total` in recent builds
 * and `llama_server_prompt_tokens_total` in older ones; both prefixes are
 * stripped so the summary does not depend on the build that produced it.
 * Malformed lines are skipped instead of throwing: metrics are an enrichment,
 * never a reason for a panel route to fail.
 */

const COUNTERS = new Set([
  'prompt_tokens_total',
  'prompt_tokens_cached_total',
  'prompt_seconds_total',
  'tokens_predicted_total',
  'tokens_predicted_seconds_total',
  'n_decode_total',
  'n_tokens_max',
  'spec_decode_num_draft_tokens_total',
  'spec_decode_num_accepted_tokens_total',
  'spec_decode_num_drafts_total',
]);

const GAUGES = new Set([
  'prompt_tokens_seconds',
  'predicted_tokens_seconds',
  'requests_processing',
  'requests_deferred',
  'n_busy_slots_per_decode',
]);

const ACCEPTED_PER_POS = 'spec_decode_num_accepted_tokens_per_pos_total';

export function canonicalMetricName(name) {
  let value = String(name || '');
  if (value.startsWith('llamacpp:')) value = value.slice('llamacpp:'.length);
  else if (value.startsWith('llama_server_')) value = value.slice('llama_server_'.length);
  return value;
}

function round(value, digits = 3) {
  if (!Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function parseSampleValue(raw) {
  const text = String(raw || '');
  if (text === 'NaN') return NaN;
  if (text === '+Inf' || text === 'Inf' || text === '+Infinity') return Infinity;
  if (text === '-Inf' || text === '-Infinity') return -Infinity;
  if (!/^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(text)) return null;
  return Number(text);
}

function parseLabels(text) {
  const labels = {};
  let index = 0;
  while (index < text.length) {
    while (index < text.length && /[\s,]/.test(text[index])) index += 1;
    if (index >= text.length) break;
    const match = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*"/.exec(text.slice(index));
    if (!match) break;
    index += match[0].length;
    let value = '';
    let closed = false;
    while (index < text.length) {
      const ch = text[index];
      if (ch === '\\') {
        const next = text[index + 1];
        if (next === 'n') value += '\n';
        else if (next === '\\') value += '\\';
        else if (next === '"') value += '"';
        else value += next ?? '';
        index += 2;
      } else if (ch === '"') {
        closed = true;
        index += 1;
        break;
      } else {
        value += ch;
        index += 1;
      }
    }
    if (!closed) break;
    labels[match[1]] = value;
  }
  return labels;
}

/**
 * @param {string} text raw Prometheus exposition text
 * @returns {{ name: string, labels: Record<string,string>, value: number }[]}
 */
export function parsePrometheus(text) {
  const samples = [];
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const nameEnd = line.search(/[{\s]/);
    if (nameEnd <= 0) continue;
    const name = line.slice(0, nameEnd);
    if (!/^[A-Za-z_:][A-Za-z0-9_:]*$/.test(name)) continue;
    let rest = line.slice(nameEnd).trimStart();
    let labels = {};
    if (rest.startsWith('{')) {
      let inQuotes = false;
      let escaped = false;
      let close = -1;
      for (let i = 1; i < rest.length; i += 1) {
        const ch = rest[i];
        if (escaped) { escaped = false; continue; }
        if (ch === '\\') { escaped = true; continue; }
        if (ch === '"') { inQuotes = !inQuotes; continue; }
        if (ch === '}' && !inQuotes) { close = i; break; }
      }
      if (close < 0) continue;
      labels = parseLabels(rest.slice(1, close));
      rest = rest.slice(close + 1).trimStart();
    }
    const parts = rest.split(/\s+/).filter(Boolean);
    if (!parts.length) continue;
    const value = parseSampleValue(parts[0]);
    if (value === null) continue;
    samples.push({ name, labels, value });
  }
  return samples;
}

function countable(value) {
  return Number.isFinite(value) ? value : null;
}

function finiteOrNull(value) {
  return Number.isFinite(value) ? round(value) : null;
}

/**
 * Fold raw samples into the fields the panel cares about.
 * @param {{ name: string, labels: Record<string,string>, value: number }[]} samples
 */
export function summarizePrometheus(samples) {
  const counters = {};
  const gauges = {};
  let acceptedPerPos = 0;
  let hasAcceptedPerPos = false;
  for (const sample of Array.isArray(samples) ? samples : []) {
    if (!sample || typeof sample !== 'object') continue;
    const name = canonicalMetricName(sample.name);
    const value = Number(sample.value);
    if (name === ACCEPTED_PER_POS) {
      if (Number.isFinite(value)) {
        acceptedPerPos += value;
        hasAcceptedPerPos = true;
      }
      continue;
    }
    if (COUNTERS.has(name)) {
      counters[name] = (Number.isFinite(counters[name]) ? counters[name] : 0) + (Number.isFinite(value) ? value : 0);
    } else if (GAUGES.has(name)) {
      gauges[name] = Number.isFinite(value) ? value : null;
    }
  }
  const draftTokensTotal = countable(counters.spec_decode_num_draft_tokens_total);
  const draftAcceptedDirect = countable(counters.spec_decode_num_accepted_tokens_total);
  const draftAcceptedTotal = draftAcceptedDirect ?? (hasAcceptedPerPos ? acceptedPerPos : null);
  const draftAcceptance = draftTokensTotal !== null && draftTokensTotal > 0 && draftAcceptedTotal !== null
    ? round(draftAcceptedTotal / draftTokensTotal)
    : null;
  return {
    promptTokensTotal: countable(counters.prompt_tokens_total),
    promptTokensCachedTotal: countable(counters.prompt_tokens_cached_total),
    promptSecondsTotal: countable(counters.prompt_seconds_total),
    tokensPredictedTotal: countable(counters.tokens_predicted_total),
    tokensPredictedSecondsTotal: countable(counters.tokens_predicted_seconds_total),
    nDecodeTotal: countable(counters.n_decode_total),
    nTokensMax: countable(counters.n_tokens_max),
    draftTokensTotal,
    draftAcceptedTotal,
    draftStepsTotal: countable(counters.spec_decode_num_drafts_total),
    promptTokensPerSecond: finiteOrNull(gauges.prompt_tokens_seconds),
    predictedTokensPerSecond: finiteOrNull(gauges.predicted_tokens_seconds),
    requestsProcessing: finiteOrNull(gauges.requests_processing),
    requestsDeferred: finiteOrNull(gauges.requests_deferred),
    busySlotsPerDecode: finiteOrNull(gauges.n_busy_slots_per_decode),
    draftAcceptance,
    sampleCount: Array.isArray(samples) ? samples.length : 0,
  };
}
