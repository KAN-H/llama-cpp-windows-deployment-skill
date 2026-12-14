#!/usr/bin/env node
/**
 * T20 host GPU smoke: isolated, read-only against existing models/services.
 *
 *   node tools/gpu-smoke.mjs --llama-server <llama-server.exe> --model <file.gguf> \
 *     [--port 18099] [--workdir <temp dir>] [--report <out.json>] \
 *     [--guard-url http://127.0.0.1:8082/health ...] [--keep-workdir]
 *
 * Starts the given llama-server on a loopback port with its working directory
 * in a throwaway directory, waits for /health, sends one short chat request,
 * reads /metrics and /props through lib/metrics/collect.js, then stops only
 * its own child process, checks that VRAM returns to the pre-start level and
 * that the port is released, and deletes the throwaway directory.
 *
 * It never touches the model file, never kills by image name and refuses the
 * default llama.cpp deployment ports used by a live private router/shim.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { collectLiveMetrics, buildMetricsRecord } from '../packages/llamacpp/lib/metrics/collect.js';

const RESERVED_PORTS = new Set([8080, 8081, 8082, 8084, 8086, 8090, 8099]);

function parseArgs(argv) {
  const out = {
    llamaServer: '', model: '', port: 18099, workdir: '', report: '', keepWorkdir: false,
    guardUrls: [], loadTimeoutSec: 180, requestTimeoutSec: 180, minVramIncreaseMiB: 256,
    vramToleranceMiB: 512, maxSeconds: 420,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--llama-server') out.llamaServer = next() || '';
    else if (a === '--model') out.model = next() || '';
    else if (a === '--port') out.port = Math.trunc(Number(next()));
    else if (a === '--workdir') out.workdir = next() || '';
    else if (a === '--report') out.report = next() || '';
    else if (a === '--guard-url') out.guardUrls.push(next() || '');
    else if (a === '--keep-workdir') out.keepWorkdir = true;
    else if (a === '--load-timeout') out.loadTimeoutSec = Number(next());
    else if (a === '--request-timeout') out.requestTimeoutSec = Number(next());
    else if (a === '--min-vram-increase') out.minVramIncreaseMiB = Number(next());
    else if (a === '--vram-tolerance') out.vramToleranceMiB = Number(next());
    else if (a === '--max-seconds') out.maxSeconds = Number(next());
  }
  return out;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function runCapture(command, args, timeoutMs = 8000) {
  const r = spawnSync(command, args, {
    encoding: 'utf8', timeout: timeoutMs, windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return { status: typeof r.status === 'number' ? r.status : -1, stdout: r.stdout || '', stderr: r.stderr || r.error?.message || '' };
}

function readGpuSample() {
  const sample = { at: new Date().toISOString(), usedMiB: null, freeMiB: null, totalMiB: null, name: '', procs: [], error: '' };
  const gpu = runCapture('nvidia-smi', ['--query-gpu=name,memory.used,memory.free,memory.total', '--format=csv,noheader,nounits']);
  if (gpu.status !== 0) {
    sample.error = (gpu.stderr || 'nvidia-smi failed').trim().split(/\r?\n/)[0];
    return sample;
  }
  const line = gpu.stdout.split(/\r?\n/).find((l) => l.trim());
  if (!line) {
    sample.error = 'nvidia-smi returned no rows';
    return sample;
  }
  const parts = line.split(',').map((s) => s.trim());
  sample.name = parts[0] || '';
  sample.usedMiB = Number(parts[1]);
  sample.freeMiB = Number(parts[2]);
  sample.totalMiB = Number(parts[3]);
  const procs = runCapture('nvidia-smi', ['--query-compute-apps=pid,process_name,used_memory', '--format=csv,noheader']);
  if (procs.status === 0) {
    sample.procs = procs.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
      const [pid, name, mem] = l.split(',').map((s) => s.trim());
      return { pid: Number(pid), name: name || '', memory: mem || '' };
    }).filter((p) => Number.isFinite(p.pid));
  }
  return sample;
}

async function probeUrl(url, timeoutMs = 3000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    await res.arrayBuffer().catch(() => {});
    return { url, ok: res.ok, status: res.status };
  } catch (error) {
    return { url, ok: false, status: 0, error: String(error?.cause?.code || error?.message || error).slice(0, 120) };
  } finally {
    clearTimeout(timer);
  }
}

async function portClosed(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    let done = false;
    const finish = (closed) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(closed);
    };
    socket.setTimeout(500);
    socket.once('connect', () => finish(false));
    socket.once('timeout', () => finish(true));
    socket.once('error', () => finish(true));
  });
}

async function fetchJson(url, options = {}, timeoutMs = 5000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* non-JSON body */ }
    return { ok: res.ok, status: res.status, json, text: text.slice(0, 500) };
  } catch (error) {
    return { ok: false, status: 0, json: null, error: String(error?.cause?.code || error?.message || error) };
  } finally {
    clearTimeout(timer);
  }
}

function tailFile(file, maxLines = 30) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    return text.split(/\r?\n/).filter(Boolean).slice(-maxLines);
  } catch {
    return [];
  }
}

const args = parseArgs(process.argv.slice(2));
const checks = {
  inputsValid: false, gpuVisible: false, portAvailable: false, serverStarted: false,
  serverHealthy: false, inferenceOk: false, replyOk: false, vramIncreased: false,
  vramReleased: false, portClosed: false, guardsUnchanged: false, metricsCollectorOk: false,
  metricsRecordOk: false,
};
const problems = [];
const started = Date.now();
const deadline = started + Math.max(10, args.maxSeconds) * 1000;

const report = {
  ok: false, startedAt: new Date(started).toISOString(), durationMs: 0,
  config: { port: args.port, workdir: args.workdir || null, llamaServer: args.llamaServer || null, model: args.model || null },
  checks, problems, gpu: {}, inference: null, metrics: null, metricsRecord: null,
  guards: [], serverLogTail: [], cleanup: {},
};

let child = null;
let logStream = null;

function finish() {
  report.durationMs = Date.now() - started;
  report.ok = Object.values(checks).every(Boolean)
    && (args.keepWorkdir || report.cleanup.workdirRemoved === true);
  report.finishedAt = new Date().toISOString();
}

try {
  if (!args.llamaServer || !fs.existsSync(args.llamaServer)) problems.push('llama-server executable not found');
  if (!args.model || !fs.existsSync(args.model)) problems.push('model file not found');
  if (!(args.port > 0 && args.port < 65536)) problems.push('invalid port');
  if (RESERVED_PORTS.has(args.port)) problems.push(`port ${args.port} is reserved for a live deployment`);
  checks.inputsValid = problems.length === 0;
  if (!checks.inputsValid) throw new Error(problems.join('; '));

  const workdir = path.resolve(args.workdir || path.join(os.tmpdir(), `llamacpp-gpu-smoke-${process.pid}`));
  report.config.workdir = workdir;
  if (fs.existsSync(workdir)) {
    if (args.workdir) throw new Error(`workdir already exists, refusing to reuse: ${workdir}`);
    fs.rmSync(workdir, { recursive: true, force: true });
  }
  fs.mkdirSync(workdir, { recursive: true });

  if (!(await portClosed(args.port))) throw new Error(`port ${args.port} is already in use`);
  checks.portAvailable = true;

  const guardsBefore = [];
  for (const url of args.guardUrls.filter(Boolean)) guardsBefore.push(await probeUrl(url));

  const before = readGpuSample();
  report.gpu.before = before;
  checks.gpuVisible = before.usedMiB !== null && Number.isFinite(before.usedMiB);
  if (!checks.gpuVisible) throw new Error(`nvidia-smi unavailable: ${before.error || 'no sample'}`);

  const logFile = path.join(workdir, 'server.log');
  logStream = fs.openSync(logFile, 'a');
  const serverArgs = [
    '--model', path.resolve(args.model),
    '--alias', 'gpu-smoke',
    '--host', '127.0.0.1',
    '--port', String(args.port),
    '--ctx-size', '4096',
    '-ngl', '99',
    '-fa', 'on',
    '--no-mmproj',
    '--no-webui',
    '--metrics',
    '--log-file', path.join(workdir, 'llama-server.log'),
  ];
  // A user-level LLAMA_API_KEY / LLAMA_ARG_API_KEY* would silently enable
  // authentication on the test server; strip every LLAMA_* variable.
  const childEnv = { ...process.env };
  for (const key of Object.keys(childEnv)) {
    if (/^LLAMA_/i.test(key)) delete childEnv[key];
  }
  child = spawn(path.resolve(args.llamaServer), serverArgs, {
    cwd: workdir, env: childEnv, stdio: ['ignore', logStream, logStream], windowsHide: true,
  });
  let exited = false;
  let exitInfo = null;
  child.once('exit', (code, signal) => { exited = true; exitInfo = { code, signal }; });
  checks.serverStarted = child.pid > 0;
  report.config.spawnedPid = child.pid;

  const base = `http://127.0.0.1:${args.port}`;
  const loadDeadline = Math.min(deadline, Date.now() + Math.max(10, args.loadTimeoutSec) * 1000);
  let health = null;
  while (Date.now() < loadDeadline) {
    if (exited) throw new Error(`llama-server exited before becoming healthy (${JSON.stringify(exitInfo)})`);
    health = await fetchJson(`${base}/health`, {}, 2000);
    if (health.ok && (!health.json || health.json.status === undefined || health.json.status === 'ok')) {
      checks.serverHealthy = true;
      break;
    }
    await sleep(500);
  }
  if (!checks.serverHealthy) throw new Error('llama-server /health did not become ready in time');
  report.loadMs = Date.now() - started;

  const during = readGpuSample();
  report.gpu.during = during;
  const increase = (during.usedMiB ?? 0) - before.usedMiB;
  report.gpu.vramIncreaseMiB = increase;
  checks.vramIncreased = increase >= args.minVramIncreaseMiB;

  const t0 = Date.now();
  const completion = await fetchJson(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'gpu-smoke',
      messages: [{ role: 'user', content: 'Reply with the single word: OK' }],
      max_tokens: 8,
      temperature: 0,
    }),
  }, Math.max(10, args.requestTimeoutSec) * 1000);
  const completionMs = Date.now() - t0;
  const message = completion.json?.choices?.[0]?.message;
  const reply = String(message?.content ?? '').trim();
  report.inference = {
    httpStatus: completion.status, elapsedMs: completionMs,
    reply: reply.slice(0, 200),
    usage: completion.json?.usage ?? null,
    timings: completion.json?.timings ?? null,
    error: completion.ok ? null : (completion.error || completion.text || null),
  };
  checks.inferenceOk = completion.ok === true && reply.length > 0;
  checks.replyOk = /\bok\b/i.test(reply);
  if (!checks.inferenceOk) throw new Error(`inference request failed (HTTP ${completion.status})`);

  const live = await collectLiveMetrics({ routerBase: base, timeoutMs: 5000 });
  const prom = live.prometheus;
  checks.metricsCollectorOk = live.ok === true && live.unavailable === false
    && Boolean(prom) && ((prom.tokensPredictedTotal ?? 0) > 0 || (prom.predictedTokensPerSecond ?? 0) > 0);
  const record = buildMetricsRecord({
    live,
    timings: completion.json?.timings,
    model: 'gpu-smoke',
    params: live.params,
    hw: { gpu: before.name },
    source: 'probe',
  });
  checks.metricsRecordOk = Boolean(record && record.model === 'gpu-smoke'
    && typeof record.paramsHash === 'string' && record.paramsHash.startsWith('sha256:')
    && (record.metrics?.decodeTps === null || typeof record.metrics?.decodeTps === 'number')
    && (record.metrics?.decodeTps === null || record.metrics.decodeTps > 0));
  report.metrics = {
    sources: live.sources,
    unavailable: live.unavailable,
    errors: live.errors,
    prometheus: prom ? {
      tokensPredictedTotal: prom.tokensPredictedTotal,
      promptTokensTotal: prom.promptTokensTotal,
      predictedTokensPerSecond: prom.predictedTokensPerSecond,
      promptTokensPerSecond: prom.promptTokensPerSecond,
      draftAcceptance: prom.draftAcceptance,
    } : null,
    props: live.props ? { model_alias: live.props.model_alias, build_info: live.props.build_info } : null,
  };
  report.metricsRecord = record;

  // Stop only our own child process.
  if (child && !exited) {
    child.kill();
    const stopDeadline = Date.now() + 10000;
    while (!exited && Date.now() < stopDeadline) await sleep(200);
    if (!exited) {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 10000 });
      const forceDeadline = Date.now() + 5000;
      while (!exited && Date.now() < forceDeadline) await sleep(200);
    }
  }
  report.cleanup.exit = exitInfo || (exited ? { code: null, signal: null } : { code: null, signal: null });

  const releaseDeadline = Math.min(deadline, Date.now() + 15000);
  let after = readGpuSample();
  while (Date.now() < releaseDeadline) {
    const ownStillListed = after.procs.some((p) => p.pid === child?.pid);
    const released = after.usedMiB !== null && after.usedMiB <= before.usedMiB + args.vramToleranceMiB && !ownStillListed;
    if (released) break;
    await sleep(500);
    after = readGpuSample();
  }
  report.gpu.after = after;
  checks.vramReleased = after.usedMiB !== null
    && after.usedMiB <= before.usedMiB + args.vramToleranceMiB
    && !after.procs.some((p) => p.pid === child?.pid);

  const portDeadline = Date.now() + 10000;
  while (Date.now() < portDeadline) {
    if (await portClosed(args.port)) { checks.portClosed = true; break; }
    await sleep(300);
  }

  if (guardsBefore.length > 0) {
    const guardsAfter = [];
    for (const b of guardsBefore) guardsAfter.push(await probeUrl(b.url));
    report.guards = guardsBefore.map((b, i) => ({ url: b.url, before: { ok: b.ok, status: b.status }, after: { ok: guardsAfter[i].ok, status: guardsAfter[i].status } }));
    checks.guardsUnchanged = report.guards.every((g) => g.before.ok === g.after.ok && g.before.status === g.after.status);
  } else {
    checks.guardsUnchanged = true;
  }

  report.serverLogTail = tailFile(path.join(workdir, 'llama-server.log'), 20);
  if (report.serverLogTail.length === 0) report.serverLogTail = tailFile(logFile, 20);

  if (!args.keepWorkdir) {
    try { fs.rmSync(workdir, { recursive: true, force: true }); } catch { /* reported below */ }
    report.cleanup.workdir = workdir;
    report.cleanup.workdirRemoved = !fs.existsSync(workdir);
  } else {
    report.cleanup.workdir = workdir;
    report.cleanup.workdirRemoved = false;
    report.cleanup.kept = true;
  }
} catch (error) {
  problems.push(String(error?.message || error));
  report.outcome = 'threw';
} finally {
  if (logStream !== null) {
    try { fs.closeSync(logStream); } catch { /* ignore */ }
  }
  if (child && !child.killed && child.exitCode === null) {
    try { child.kill(); } catch { /* ignore */ }
    await sleep(500);
    try { if (child.exitCode === null) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 10000 }); } catch { /* ignore */ }
  }
  if (report.serverLogTail.length === 0 && report.config.workdir) {
    const tail = tailFile(path.join(report.config.workdir, 'llama-server.log'), 20);
    report.serverLogTail = tail.length > 0 ? tail : tailFile(path.join(report.config.workdir, 'server.log'), 20);
  }
  if (report.config.workdir && !args.keepWorkdir && !report.cleanup.workdirRemoved) {
    try {
      if (fs.existsSync(report.config.workdir)) fs.rmSync(report.config.workdir, { recursive: true, force: true });
    } catch { /* ignore */ }
    report.cleanup.workdirRemoved = !fs.existsSync(report.config.workdir);
    if (!report.cleanup.workdirRemoved) problems.push(`workdir still exists: ${report.config.workdir}`);
  }
  finish();
  const text = JSON.stringify(report, null, 2);
  if (args.report) {
    fs.mkdirSync(path.dirname(path.resolve(args.report)), { recursive: true });
    fs.writeFileSync(args.report, `${text}\n`, 'utf8');
  }
  const failed = Object.entries(checks).filter(([, v]) => !v).map(([k]) => k);
  console.log(`gpu-smoke: ${report.ok ? 'PASS' : 'FAIL'} (${report.durationMs} ms)`);
  if (failed.length) console.log(`failed checks: ${failed.join(', ')}`);
  if (problems.length) console.log(`problems: ${problems.join(' | ')}`);
  console.log(`report: ${args.report ? path.resolve(args.report) : '(stdout below)'}`);
  if (!args.report) console.log(text);
  process.exitCode = report.ok ? 0 : 1;
}
