/**
 * JSONL metrics store with rotation (T09).
 *
 * One JSON object per line under `<userData>/metrics.jsonl`. Rotation keeps at
 * most `maxPerModel` records per model and `maxBytes` bytes in total, always
 * dropping the oldest records first and leaving one cumulative `rollup` line
 * that records how many records were trimmed (per model).
 */
import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_MAX_PER_MODEL = 200;
export const DEFAULT_MAX_BYTES = 20 * 1024 * 1024;

function positiveInt(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.trunc(number) : fallback;
}

function nowIso(now) {
  const value = typeof now === 'function' ? now() : now;
  return value instanceof Date ? value.toISOString() : new Date().toISOString();
}

function mergeRollup(previous, counts, at) {
  const byModel = { ...(previous && previous.byModel && typeof previous.byModel === 'object' ? previous.byModel : {}) };
  let added = 0;
  for (const [model, count] of Object.entries(counts || {})) {
    if (!Number.isFinite(count) || count <= 0) continue;
    byModel[model] = (Number(byModel[model]) || 0) + count;
    added += count;
  }
  if (!added && previous) return previous;
  return {
    type: 'rollup',
    at,
    firstTrimmedAt: previous?.firstTrimmedAt || at,
    trimmed: (Number(previous?.trimmed) || 0) + added,
    byModel,
  };
}

/**
 * @param {{ file: string, maxPerModel?: number, maxBytes?: number, now?: () => Date }} options
 */
export function createMetricsStore(options = {}) {
  if (!options.file) throw new Error('metrics store needs a file path');
  const file = path.resolve(options.file);
  const maxPerModel = positiveInt(options.maxPerModel, DEFAULT_MAX_PER_MODEL);
  const maxBytes = positiveInt(options.maxBytes, DEFAULT_MAX_BYTES);
  const now = typeof options.now === 'function' ? options.now : () => new Date();

  function readState() {
    let raw = '';
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch {
      return { records: [], rollup: null };
    }
    const records = [];
    let rollup = null;
    for (const line of raw.split(/\r?\n/)) {
      const text = line.trim();
      if (!text) continue;
      let parsed;
      try { parsed = JSON.parse(text); } catch { continue; }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      if (parsed.type === 'rollup') rollup = parsed;
      else records.push(parsed);
    }
    return { records, rollup };
  }

  function persist(lines, rollupLine) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const text = `${rollupLine ? `${rollupLine}\n` : ''}${lines.map((line) => `${line}\n`).join('')}`;
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, file);
    return text;
  }

  function summarize(records, rollup, bytes) {
    const byModel = {};
    for (const record of records) {
      const model = String(record.model || 'unknown');
      byModel[model] = (byModel[model] || 0) + 1;
    }
    return {
      file,
      bytes,
      total: records.length,
      models: byModel,
      rollup: rollup || null,
      limits: { maxPerModel, maxBytes },
    };
  }

  /**
   * Append one record and enforce both rotation caps.
   * @param {object} record
   */
  function append(record) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      throw new Error('metrics record must be an object');
    }
    const at = nowIso(now);
    const entry = { ...record };
    if (!entry.ts) entry.ts = at;
    if (typeof entry.model !== 'string' || !entry.model) entry.model = 'unknown';

    const state = readState();
    const records = state.records.concat([entry]);
    const trimmedCounts = {};
    const bump = (model, count = 1) => {
      const key = String(model || 'unknown');
      trimmedCounts[key] = (trimmedCounts[key] || 0) + count;
    };

    // 1) per-model cap: drop the oldest entries of any model above the cap
    const byModel = new Map();
    for (let index = 0; index < records.length; index += 1) {
      const model = String(records[index].model || 'unknown');
      if (!byModel.has(model)) byModel.set(model, []);
      byModel.get(model).push(index);
    }
    const drop = new Set();
    for (const [model, indices] of byModel) {
      if (indices.length <= maxPerModel) continue;
      const excess = indices.slice(0, indices.length - maxPerModel);
      for (const index of excess) drop.add(index);
      bump(model, excess.length);
    }
    const kept = records.filter((_record, index) => !drop.has(index));

    // 2) global byte cap: drop globally oldest records until the file fits
    let lines = kept.map((item) => JSON.stringify(item));
    let rollup = state.rollup ? { ...state.rollup } : null;
    if (Object.keys(trimmedCounts).length) rollup = mergeRollup(rollup, trimmedCounts, at);
    let rollupLine = rollup ? JSON.stringify(rollup) : '';
    let totalBytes = lines.reduce((sum, line) => sum + Buffer.byteLength(line, 'utf8') + 1, 0)
      + (rollupLine ? Buffer.byteLength(rollupLine, 'utf8') + 1 : 0);
    let byteTrimmed = 0;
    while (totalBytes > maxBytes && lines.length > 0) {
      const line = lines.shift();
      const removed = kept.shift();
      totalBytes -= Buffer.byteLength(line, 'utf8') + 1;
      bump(removed.model, 1);
      byteTrimmed += 1;
      const nextRollup = mergeRollup(rollup, { [String(removed.model || 'unknown')]: 1 }, at);
      const nextLine = JSON.stringify(nextRollup);
      totalBytes += Buffer.byteLength(nextLine, 'utf8') - Buffer.byteLength(rollupLine, 'utf8');
      rollup = nextRollup;
      rollupLine = nextLine;
      if (!rollupLine) break;
    }
    // `trimmedCounts` already counted per-model drops; merge any byte trims into one rollup.
    if (byteTrimmed > 0) {
      // rollup already reflects the byte trims; nothing else to merge
    }
    const text = persist(lines, rollupLine);
    return {
      ok: true,
      record: entry,
      trimmed: Object.values(trimmedCounts).reduce((sum, count) => sum + count, 0),
      bytes: Buffer.byteLength(text, 'utf8'),
      summary: summarize(kept, rollup, Buffer.byteLength(text, 'utf8')),
    };
  }

  /**
   * Newest first; optional model filter and limit.
   * @param {{ model?: string, limit?: number }} [query]
   */
  function list(query = {}) {
    const { model = '', limit } = query;
    let records = readState().records;
    if (model) records = records.filter((record) => record.model === model);
    records = records.slice().reverse();
    const max = Number(limit);
    if (Number.isFinite(max) && max > 0) records = records.slice(0, Math.trunc(max));
    return records;
  }

  function summary() {
    const { records, rollup } = readState();
    let bytes = 0;
    try { bytes = Buffer.byteLength(fs.readFileSync(file, 'utf8'), 'utf8'); } catch { bytes = 0; }
    return summarize(records, rollup, bytes);
  }

  return { file, maxPerModel, maxBytes, append, list, summary };
}
