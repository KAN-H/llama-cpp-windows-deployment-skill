#!/usr/bin/env node
/**
 * Repeatable wizard acceptance driver (T19).
 *
 * Drives the standalone Web UI backend through the same HTTP API the panel
 * uses, on a fresh or existing launcher root:
 *
 *   setup/state -> (download-llamacpp | build-llamacpp importFrom)
 *   -> install-payload (plan + job) -> import-model (plan + copy)
 *   -> apply-update job -> start-router -> inference smoke -> metrics files
 *   -> service/stop -> optional cleanup
 *
 * Usage:
 *   node tools/acceptance/wizard-e2e.mjs --root <launcherRoot> --model <file.gguf> \
 *     [--download-llamacpp] [--import-llama <dir with llama-server.exe>] \
 *     [--github-build b13265] [--port 18099] [--router-port 8082] \
 *     [--data-dir <dir>] [--report <out.json>] [--cleanup-root] \
 *     [--profile <cordis.patch.yml> [--apply-profile]] [--job-timeout 900]
 *
 * Network access for --download-llamacpp follows LLAMACPP_GH_MIRROR in the
 * inherited environment. The model file is copied into <root>/models by the
 * import step (source is left untouched).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVE = path.resolve(HERE, '../../packages/llamacpp/bin/serve.mjs');
const RESERVED_PORTS = new Set([8080, 8081, 8082, 8084, 8086, 8090, 8099]);

function parseArgs(argv) {
  const out = {
    root: '', model: '', port: 18099, routerPort: 8082, dataDir: '', report: '',
    download: false, importLlama: '', githubBuild: '', cleanupRoot: false,
    profile: '', applyProfile: false, jobTimeoutSec: 900, keepRouter: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => argv[++i] || '';
    if (a === '--root') out.root = next();
    else if (a === '--model') out.model = next();
    else if (a === '--port') out.port = Math.trunc(Number(next()));
    else if (a === '--router-port') out.routerPort = Math.trunc(Number(next()));
    else if (a === '--data-dir') out.dataDir = next();
    else if (a === '--report') out.report = next();
    else if (a === '--download-llamacpp') out.download = true;
    else if (a === '--import-llama') out.importLlama = next();
    else if (a === '--github-build') out.githubBuild = next();
    else if (a === '--cleanup-root') out.cleanupRoot = true;
    else if (a === '--profile') out.profile = next();
    else if (a === '--apply-profile') out.applyProfile = true;
    else if (a === '--job-timeout') out.jobTimeoutSec = Number(next());
    else if (a === '--keep-router') out.keepRouter = true;
  }
  return out;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function portFree(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    let done = false;
    const finish = (free) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(free);
    };
    socket.setTimeout(400);
    socket.once('connect', () => finish(false));
    socket.once('timeout', () => finish(true));
    socket.once('error', () => finish(true));
  });
}

function readJsonLines(file, limit = 5) {
  try {
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => l.trim());
    const parsed = [];
    for (const line of lines.slice(-limit)) {
      try { parsed.push(JSON.parse(line)); } catch { /* skip corrupt line */ }
    }
    return parsed;
  } catch {
    return [];
  }
}

const args = parseArgs(process.argv.slice(2));
const started = Date.now();
const report = {
  ok: false, startedAt: new Date(started).toISOString(), durationMs: 0,
  env: { node: process.version, platform: process.platform, arch: process.arch },
  config: {
    root: args.root ? path.resolve(args.root) : '', model: args.model ? path.resolve(args.model) : '',
    port: args.port, routerPort: args.routerPort, downloadLlamacpp: args.download, importLlama: args.importLlama || null,
    githubBuild: args.githubBuild || null,
  },
  steps: [], problems: [], cleanup: {},
};
const problems = report.problems;
let serverProc = null;
let serverOut = '';
let base = '';
let token = '';
let routerStarted = false;
let routerPid = null;

async function api(method, urlPath, body, timeoutMs = 0) {
  const headers = {};
  if (token) headers['x-llamacpp-token'] = token;
  if (method !== 'GET') headers['x-dsh-llamacpp'] = '1';
  if (body !== undefined) headers['content-type'] = 'application/json';
  const controller = timeoutMs > 0 ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetch(`${base}${urlPath}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller?.signal,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* non-JSON */ }
    if (!res.ok || (json && json.ok === false)) {
      const code = json?.code ? ` [${json.code}]` : '';
      const msg = json?.error || text.slice(0, 200) || `HTTP ${res.status}`;
      const err = new Error(`${method} ${urlPath} failed${code}: ${msg}`);
      err.status = res.status;
      err.body = json;
      throw err;
    }
    return json;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function step(name, fn) {
  const t0 = Date.now();
  process.stdout.write(`- ${name} ... `);
  try {
    const detail = await fn();
    const entry = { name, ok: true, ms: Date.now() - t0, detail: detail === undefined ? null : detail };
    report.steps.push(entry);
    console.log('ok');
    return detail;
  } catch (error) {
    const entry = { name, ok: false, ms: Date.now() - t0, error: String(error?.message || error) };
    report.steps.push(entry);
    console.log('FAILED');
    throw error;
  }
}

async function waitJob(jobId, label) {
  const deadline = Date.now() + Math.max(30, args.jobTimeoutSec) * 1000;
  let lastStatus = '';
  for (;;) {
    const res = await api('GET', `/api/dsh-llamacpp/jobs/${jobId}`);
    const job = res.job || {};
    const status = String(job.state || job.status || '');
    if (status !== lastStatus) {
      console.log(`\n    [${label}] job ${jobId}: ${status || '(unknown)'}`);
      lastStatus = status;
    }
    if (status === 'succeeded') return job;
    if (status === 'failed' || status === 'cancelled') {
      let tail = '';
      try {
        const logRes = await api('GET', `/api/dsh-llamacpp/jobs/${jobId}/log?tail=30`);
        tail = typeof logRes.log === 'string' ? logRes.log
          : (Array.isArray(logRes.lines) ? logRes.lines.join('\n') : JSON.stringify(logRes).slice(0, 2000));
      } catch { /* log might be gone */ }
      const detail = job.error ? (typeof job.error === 'string' ? job.error : JSON.stringify(job.error)) : '';
      throw new Error(`${label} job ${status}${detail ? `: ${detail}` : ''}\n${tail}`);
    }
    if (Date.now() > deadline) throw new Error(`${label} job ${jobId} timed out in ${status}`);
    await sleep(1000);
  }
}

try {
  if (!args.root) throw new Error('--root is required');
  if (!args.model || !fs.existsSync(args.model)) throw new Error('--model must point to an existing .gguf file');
  if (!(args.port > 0 && args.port < 65536)) throw new Error('invalid --port');
  if (RESERVED_PORTS.has(args.port)) throw new Error(`--port ${args.port} is reserved for a live deployment`);
  if (!(await portFree(args.port))) throw new Error(`standalone port ${args.port} is already in use`);
  if (!(await portFree(args.routerPort))) throw new Error(`router port ${args.routerPort} is already in use`);
  if (args.profile && !fs.existsSync(args.profile)) throw new Error(`profile file not found: ${args.profile}`);

  const root = path.resolve(args.root);
  fs.mkdirSync(root, { recursive: true });
  const dataDir = args.dataDir ? path.resolve(args.dataDir) : path.join(root, '.llamacpp-panel');
  report.config.root = root;
  report.config.dataDir = dataDir;

  const env = { ...process.env };
  // Never leak a user-level API key into the test deployment root or Router.
  for (const key of Object.keys(env)) {
    if (/^(LLAMA_|LOCAL_LLM_)/i.test(key) && !/MIRROR/i.test(key)) delete env[key];
  }

  serverProc = spawn(process.execPath, [
    SERVE, '--root', root, '--port', String(args.port), '--data-dir', dataDir,
    '--allow-writes', '--allow-launch', '--no-open',
  ], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  serverProc.stdout.on('data', (chunk) => { serverOut += String(chunk); });
  serverProc.stderr.on('data', (chunk) => { serverOut += String(chunk); });

  const startDeadline = Date.now() + 20000;
  let url = '';
  for (;;) {
    const match = serverOut.match(/open:\s*(http:\/\/\S+)/);
    if (match) { url = match[1].trim(); break; }
    if (serverProc.exitCode !== null) throw new Error(`standalone server exited early: ${serverOut.slice(-500)}`);
    if (Date.now() > startDeadline) throw new Error(`standalone server did not print a URL: ${serverOut.slice(-500)}`);
    await sleep(150);
  }
  const parsedUrl = new URL(url);
  base = parsedUrl.origin;
  token = parsedUrl.searchParams.get('token') || '';
  if (!token) throw new Error('standalone server URL has no token');
  report.config.base = base;

  let initialState = null;
  await step('setup/state (initial)', async () => {
    initialState = await api('GET', '/api/dsh-llamacpp/setup/state');
    const detail = {
      nextStep: initialState.nextStep ?? null,
      capabilities: initialState.capabilities ?? null,
      hasBinary: initialState.binary?.present ?? initialState.llamaServer?.present ?? null,
    };
    console.log(`\n    nextStep=${detail.nextStep}`);
    return detail;
  });

  await step('setup/detect', async () => {
    const res = await api('POST', '/api/dsh-llamacpp/setup/detect', {});
    return {
      recommendation: res.recommendation ?? null,
      warnings: Array.isArray(res.warnings) ? res.warnings.length : null,
      disk: res.disk ?? null,
    };
  });

  const rootBinary = path.join(root, 'llama-server.exe');
  if (!fs.existsSync(rootBinary)) {
    if (args.importLlama) {
      await step('build-llamacpp (importFrom existing binaries)', async () => {
        const res = await api('POST', '/api/dsh-llamacpp/setup/build-llamacpp', { importFrom: path.resolve(args.importLlama) });
        const job = await waitJob(res.job.id, 'build-llamacpp');
        return { jobId: job.id, result: job.result ?? null };
      });
    } else if (args.download) {
      await step('install-llamacpp (download latest prebuilt)', async () => {
        const input = {};
        if (args.githubBuild) input.build = args.githubBuild;
        const res = await api('POST', '/api/dsh-llamacpp/setup/install-llamacpp', input);
        const job = await waitJob(res.job.id, 'download-llamacpp');
        return { jobId: job.id, result: job.result ?? null };
      });
    } else {
      throw new Error(`llama-server.exe missing at ${rootBinary}; pass --download-llamacpp or --import-llama <dir>`);
    }
    if (!fs.existsSync(rootBinary)) throw new Error(`llama-server.exe still missing after install: ${rootBinary}`);
  }

  await step('install-payload (dry-run + job)', async () => {
    const plan = await api('POST', '/api/dsh-llamacpp/setup/install-payload', { apply: false });
    if (plan.ok === false) throw new Error(`payload dry-run failed: ${plan.error || JSON.stringify(plan).slice(0, 200)}`);
    const res = await api('POST', '/api/dsh-llamacpp/setup/install-payload', { apply: true, force: false });
    const job = await waitJob(res.job.id, 'install-payload');
    return { conflicts: Array.isArray(plan.conflicts) ? plan.conflicts.length : null, jobId: job.id };
  });

  await step('import-model (plan + copy)', async () => {
    const plan = await api('POST', '/api/dsh-llamacpp/setup/import-model', { source: path.resolve(args.model), plan: true });
    const applied = await api('POST', '/api/dsh-llamacpp/setup/import-model', { source: path.resolve(args.model) });
    if (applied.ok === false) throw new Error(`import-model failed: ${applied.error || 'unknown'}`);
    return {
      chatDir: plan.chatDir ?? null,
      files: Array.isArray(plan.files) ? plan.files.length : (plan.plan?.length ?? null),
      copied: applied.copied ?? applied.files ?? null,
    };
  });

  await step('apply-update job (generate models-config.ini)', async () => {
    const res = await api('POST', '/api/dsh-llamacpp/jobs', { kind: 'apply-update', input: {} });
    const job = await waitJob(res.job.id, 'apply-update');
    return { jobId: job.id, result: job.result ?? null };
  });

  await step('setup/start-router', async () => {
    const res = await api('POST', '/api/dsh-llamacpp/setup/start-router', { port: args.routerPort, host: '127.0.0.1' });
    routerStarted = true;
    routerPid = res.pid ?? null;
    return { pid: routerPid, reused: res.reused === true, port: args.routerPort, baseUrl: res.baseUrl ?? null };
  });

  await step('setup/smoke (real inference)', async () => {
    const routerBase = `http://127.0.0.1:${args.routerPort}`;
    const res = await api('POST', '/api/dsh-llamacpp/setup/smoke', { routerBase }, 180000);
    if (res.ok !== true) throw new Error(`smoke failed: ${res.error || ''} ${res.code || ''}`.trim());
    return {
      reply: res.reply ?? null, elapsedMs: res.elapsedMs ?? null, model: res.model ?? null,
      metrics: res.metrics ?? null,
    };
  });

  await step('state files (smoke.json + metrics.jsonl)', async () => {
    const smokeFile = path.join(dataDir, 'smoke.json');
    const metricsFile = path.join(dataDir, 'metrics.jsonl');
    const smoke = fs.existsSync(smokeFile) ? JSON.parse(fs.readFileSync(smokeFile, 'utf8')) : null;
    const metrics = readJsonLines(metricsFile, 3);
    if (!smoke || smoke.ok !== true) throw new Error('smoke.json missing or not ok');
    if (metrics.length === 0) throw new Error('metrics.jsonl has no records');
    return {
      smoke: { ok: smoke.ok, model: smoke.model, reply: smoke.reply, elapsedMs: smoke.elapsedMs ?? null },
      metricsRecords: metrics.length,
      latestMetrics: metrics[metrics.length - 1],
    };
  });

  if (args.profile) {
    await step('setup/profile-append (dry-run)', async () => {
      const res = await api('POST', '/api/dsh-llamacpp/setup/profile-append', { profilePath: path.resolve(args.profile) });
      return { dryRun: res.dryRun === true, rows: res.rows?.length ?? res.plan?.rows?.length ?? null, sha256: res.sha256 ?? res.beforeSha ?? null };
    });
    if (args.applyProfile) {
      await step('setup/profile-append (apply)', async () => {
        const res = await api('POST', '/api/dsh-llamacpp/setup/profile-append', { profilePath: path.resolve(args.profile), apply: true });
        return { applied: res.applied === true, backup: res.backup ?? null };
      });
    }
  }

  if (routerStarted && !args.keepRouter) {
    await step('service/stop (router)', async () => {
      const res = await api('POST', '/api/dsh-llamacpp/service/stop', { port: args.routerPort });
      if (res.ok !== true) throw new Error(`service/stop failed: ${res.error || ''}`);
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline) {
        if (await portFree(args.routerPort)) break;
        await sleep(300);
      }
      if (!(await portFree(args.routerPort))) throw new Error(`router port ${args.routerPort} still open after stop`);
      routerStarted = false;
      return { stopped: true, port: args.routerPort, pid: res.pid ?? routerPid };
    });
  }

  if (args.cleanupRoot) {
    await step('cleanup (remove temp root and data dir)', async () => {
      const removed = [];
      for (const target of [root, dataDir]) {
        const resolveTarget = path.resolve(target);
        if (resolveTarget.length < 4) throw new Error(`refusing to remove suspicious path: ${resolveTarget}`);
        fs.rmSync(resolveTarget, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
        removed.push({ target: resolveTarget, exists: fs.existsSync(resolveTarget) });
      }
      if (removed.some((r) => r.exists)) throw new Error(`cleanup left files: ${removed.filter((r) => r.exists).map((r) => r.target).join(', ')}`);
      report.cleanup = { rootRemoved: !fs.existsSync(root), dataDirRemoved: !fs.existsSync(dataDir) };
      return removed;
    });
  }

  report.ok = true;
} catch (error) {
  problems.push(String(error?.message || error));
} finally {
  if (routerStarted && !args.keepRouter) {
    try {
      await api('POST', '/api/dsh-llamacpp/service/stop', { port: args.routerPort }, 10000);
      routerStarted = false;
    } catch (stopError) {
      problems.push(`router cleanup failed: ${String(stopError?.message || stopError)}`);
    }
  }
  if (serverProc) {
    try { serverProc.kill(); } catch { /* ignore */ }
    await sleep(300);
    if (serverProc.exitCode === null) {
      try { serverProc.kill('SIGKILL'); } catch { /* ignore */ }
    }
  }
  report.durationMs = Date.now() - started;
  report.ok = report.ok && problems.length === 0;
  report.finishedAt = new Date().toISOString();
  const text = JSON.stringify(report, null, 2);
  if (args.report) {
    fs.mkdirSync(path.dirname(path.resolve(args.report)), { recursive: true });
    fs.writeFileSync(args.report, `${text}\n`, 'utf8');
  }
  console.log(`wizard-e2e: ${report.ok ? 'PASS' : 'FAIL'} (${report.durationMs} ms)`);
  if (problems.length) console.log(`problems: ${problems.join(' | ')}`);
  console.log(`report: ${args.report ? path.resolve(args.report) : '(not written; pass --report <json>)'}`);
  if (!args.report && !report.ok) console.log(text);
  process.exitCode = report.ok ? 0 : 1;
}
