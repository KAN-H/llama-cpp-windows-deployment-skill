#!/usr/bin/env node
/**
 * Cleanup verifier: proves paths are gone and (optionally) that disk space
 * was reclaimed. It never deletes anything itself.
 *
 *   node tools/acceptance/verify-cleanup.mjs \
 *     --absent <path> [--absent <path> ...] \
 *     [--before-free <bytes> --after-free <bytes> --min-reclaim <size>] \
 *     [--json <report.json>]
 *
 * Sizes accept raw bytes or suffixes B/KB/KiB/MB/MiB/GB/GiB (1024-based).
 * Exit code 0 only when every --absent path does not exist (lstat ENOENT),
 * every path exists before deletion was checked, and reclaimed bytes are at
 * least --min-reclaim.
 */
import fs from 'node:fs';
import path from 'node:path';

function parseSize(input) {
  if (input === undefined || input === null || input === '') return null;
  const text = String(input).trim();
  if (/^-?\d+$/.test(text)) return Number(text);
  const match = text.match(/^(-?\d+(?:\.\d+)?)\s*(b|kb|kib|mb|mib|gb|gib)$/i);
  if (!match) throw new Error(`invalid size: ${input}`);
  const value = Number(match[1]);
  const unit = match[2].toLowerCase();
  const factor = {
    b: 1,
    kb: 1024, kib: 1024,
    mb: 1024 ** 2, mib: 1024 ** 2,
    gb: 1024 ** 3, gib: 1024 ** 3,
  }[unit];
  return Math.round(value * factor);
}

function lstatInfo(target) {
  try {
    const st = fs.lstatSync(target);
    return { exists: true, kind: st.isDirectory() ? 'dir' : st.isFile() ? 'file' : 'other', bytes: st.size };
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return { exists: false };
    return { exists: true, error: String(error?.code || error?.message || error) };
  }
}

const absent = [];
const present = [];
let beforeFree = null;
let afterFree = null;
let minReclaim = null;
let jsonOut = '';

const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
  const a = argv[i];
  const next = () => argv[++i];
  if (a === '--absent') absent.push(next());
  else if (a === '--present') present.push(next());
  else if (a === '--before-free') beforeFree = parseSize(next());
  else if (a === '--after-free') afterFree = parseSize(next());
  else if (a === '--min-reclaim') minReclaim = parseSize(next());
  else if (a === '--json') jsonOut = next() || '';
  else if (a === '--help' || a === '-h') {
    console.log('usage: verify-cleanup.mjs --absent <path>... [--present <path>...] [--before-free N --after-free N --min-reclaim N] [--json out.json]');
    process.exit(0);
  } else {
    console.error(`unknown argument: ${a}`);
    process.exit(2);
  }
}

const report = {
  ok: false, checkedAt: new Date().toISOString(),
  absent: [], present: [], problems: [],
};
const problems = report.problems;

if (absent.length === 0 && present.length === 0) problems.push('nothing to verify: pass at least one --absent or --present path');
for (const target of absent) {
  const info = lstatInfo(target);
  report.absent.push({ path: path.resolve(target), exists: info.exists, kind: info.kind ?? null, error: info.error ?? null });
  if (info.exists) problems.push(`still exists: ${target}`);
}
for (const target of present) {
  const info = lstatInfo(target);
  report.present.push({ path: path.resolve(target), exists: info.exists, kind: info.kind ?? null });
  if (!info.exists) problems.push(`expected to exist: ${target}`);
}

if (beforeFree !== null || afterFree !== null || minReclaim !== null) {
  if (beforeFree === null || afterFree === null) {
    problems.push('--min-reclaim / free-space checks require both --before-free and --after-free');
  } else {
    const reclaimedBytes = afterFree - beforeFree;
    report.disk = { beforeFreeBytes: beforeFree, afterFreeBytes: afterFree, reclaimedBytes };
    if (minReclaim !== null) {
      report.disk.minReclaimBytes = minReclaim;
      if (reclaimedBytes < minReclaim) problems.push(`reclaimed ${reclaimedBytes} bytes < required ${minReclaim}`);
    }
  }
}

report.ok = problems.length === 0;
if (jsonOut) {
  fs.mkdirSync(path.dirname(path.resolve(jsonOut)), { recursive: true });
  fs.writeFileSync(jsonOut, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
}
console.log(`verify-cleanup: ${report.ok ? 'PASS' : 'FAIL'}`);
for (const a of report.absent) console.log(`  absent  ${a.exists ? 'STILL EXISTS' : 'ok'}  ${a.path}`);
for (const p of report.present) console.log(`  present ${p.exists ? 'ok' : 'MISSING'}  ${p.path}`);
if (report.disk) {
  console.log(`  reclaimed: ${report.disk.reclaimedBytes} bytes (${(report.disk.reclaimedBytes / 1024 ** 3).toFixed(2)} GiB)`);
}
if (problems.length) console.log(`  problems: ${problems.join(' | ')}`);
process.exitCode = report.ok ? 0 : 1;
