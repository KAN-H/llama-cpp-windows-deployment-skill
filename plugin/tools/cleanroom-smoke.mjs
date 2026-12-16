#!/usr/bin/env node
/**
 * Clean-room smoke test for the shipped package.
 *
 * Packs @kan-h/dsh-llamacpp exactly as npm would ship it, unpacks it into an
 * empty temp tree, installs the vendored launcher payload into a second empty
 * tree, and then drives the real standalone server over loopback. Nothing is
 * read from this repository at run time except the pack input, and everything
 * created is deleted again (verified by the final assertion).
 *
 * This is deliberately NOT a substitute for the VM acceptance run: it proves
 * packaging, install-from-payload, route guards and the real launcher CLI work
 * from an empty directory, but it has no GPU, no model, and no DSH.
 *
 *   node tools/cleanroom-smoke.mjs [--keep]
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgDir = path.resolve(here, '..', 'packages', 'llamacpp');
const keep = process.argv.includes('--keep');
const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');

const checks = [];
const record = (name, ok, detail = '') => {
  checks.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
};
const must = (name, ok, detail) => {
  record(name, ok, detail);
  if (!ok) throw new Error(`cleanroom smoke failed: ${name}${detail ? ` (${detail})` : ''}`);
};

function run(command, args, options = {}) {
  // Node refuses to spawn .cmd without a shell (CVE-2024-27980), and npm is a
  // .cmd on Windows. Only our own fixed argument list is ever passed here.
  const useShell = process.platform === 'win32' && command.endsWith('.cmd');
  const result = spawnSync(command, args, { encoding: 'utf8', shell: useShell, ...options });
  if (result.error) throw new Error(`${command} ${args.join(' ')}: ${result.error.message}`);
  return result;
}

/** npm is a shell script on POSIX and a .cmd on Windows; spawnSync needs the real name. */
const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm';

function writeGguf(file, ctx) {
  const u32 = (n) => { const out = Buffer.alloc(4); out.writeUInt32LE(n); return out; };
  const u64 = (n) => { const out = Buffer.alloc(8); out.writeBigUInt64LE(BigInt(n)); return out; };
  const text = (value) => Buffer.concat([u64(Buffer.byteLength(value)), Buffer.from(value)]);
  fs.writeFileSync(file, Buffer.concat([
    Buffer.from('GGUF'), u32(3), u64(0), u64(1),
    text('general.architecture'), u32(8), text('test'),
    text('test.context_length'), u32(4), u32(ctx),
  ]));
}

async function waitForUrl(child, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => reject(new Error(`server did not print a URL in ${timeoutMs}ms:\n${buffer}`)), timeoutMs);
    child.stdout.on('data', (chunk) => {
      buffer += String(chunk);
      const match = buffer.match(/open: (http:\/\/\S+)/);
      if (match) {
        clearTimeout(timer);
        resolve({ url: match[1], log: () => buffer });
      }
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited early (${code}):\n${buffer}`));
    });
  });
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-cleanroom-'));
const tarballDir = path.join(root, 'tarball');
const unpacked = path.join(root, 'unpacked');
const launcherRoot = path.join(root, 'deploy');
const chatDir = path.join(root, 'models');
let child = null;

try {
  fs.mkdirSync(tarballDir, { recursive: true });
  fs.mkdirSync(unpacked, { recursive: true });
  fs.mkdirSync(path.join(launcherRoot, 'launcher'), { recursive: true });
  fs.mkdirSync(path.join(chatDir, 'Example'), { recursive: true });

  // ---------------------------------------------------------------- pack
  const pack = run(NPM, ['pack', '--json', '--pack-destination', tarballDir], { cwd: pkgDir });
  if (pack.status !== 0) throw new Error(`npm pack failed: ${pack.stderr || pack.stdout}`);
  const [meta] = JSON.parse(pack.stdout);
  const shipped = meta.files.map((file) => file.path).sort();
  must('npm pack produces a tarball', fs.existsSync(path.join(tarballDir, meta.filename)), meta.filename);
  must('the vendored launcher payload ships inside the package',
    shipped.includes('skill/scripts/launcher_gen/llama_hub.py'), `${shipped.length} files`);
  must('planning material is excluded from the tarball',
    !shipped.some((file) => file.includes('.dev-notes') || file.startsWith('local/') || file.includes('node_modules')));

  const untar = run('tar', ['-xzf', path.join(tarballDir, meta.filename), '-C', unpacked]);
  if (untar.status !== 0) throw new Error(`tar failed: ${untar.stderr}`);
  const installed = path.join(unpacked, 'package');
  must('the unpacked package exposes the standalone entry',
    fs.existsSync(path.join(installed, 'bin', 'serve.mjs')));

  // ------------------------------------------------- install the payload
  const payload = path.join(installed, 'skill', 'scripts', 'launcher_gen');
  for (const name of fs.readdirSync(payload)) {
    if (name.endsWith('.py')) fs.copyFileSync(path.join(payload, name), path.join(launcherRoot, 'launcher', name));
  }
  const launcherDir = path.join(launcherRoot, 'launcher');
  fs.writeFileSync(path.join(chatDir, 'Example', 'model.gguf'), Buffer.alloc(0));
  writeGguf(path.join(chatDir, 'Example', 'model.gguf'), 131072);
  fs.writeFileSync(path.join(launcherDir, 'launcher-models.json'),
    JSON.stringify({ chat_dir: chatDir }));
  const iniPath = path.join(chatDir, 'models-config.ini');

  const env = {
    ...process.env,
    LAUNCHER_DIR: launcherDir,
    CHAT_DIR: chatDir,
    PYTHONIOENCODING: 'utf-8',
    PYTHONDONTWRITEBYTECODE: '1',
  };
  const hub = (args) => run(python, [path.join(launcherDir, 'llama_hub.py'), ...args], { cwd: launcherRoot, env });

  const preview = hub(['--params-preview', '--json']);
  must('the freshly installed payload answers --params-preview --json', preview.status === 0, preview.stderr.slice(0, 200));

  // ------------------------------------------- cold start, as documented
  const coldStart = hub(['--fix-moe', '--yes']);
  const coldText = `${coldStart.stdout}\n${coldStart.stderr}`;
  must('a registry with no launcher definitions reports a cold start, not a traceback',
    coldStart.status === 1 && /cold start/.test(coldText) && !/Traceback/.test(coldText),
    coldText.split('\n').filter((line) => line.trim()).slice(-3).join(' / '));

  const assets = path.join(installed, 'skill', 'references', 'assets');
  must('the launcher templates ship with the package',
    fs.existsSync(path.join(assets, 'start-CPU-Toolcall-Launcher.bat')));
  fs.copyFileSync(path.join(assets, 'start-CPU-Toolcall-Launcher.bat'),
    path.join(launcherDir, 'start-CPU-Toolcall-Launcher.bat'));
  const extract = hub(['--extract']);
  must('--extract bootstraps a registry from the shipped template', extract.status === 0,
    (extract.stdout || extract.stderr).split('\n').slice(-2).join(' '));
  const registry = JSON.parse(fs.readFileSync(path.join(launcherDir, 'launcher-models.json'), 'utf8'));
  must('the bootstrapped registry declares the CPU launcher',
    Boolean(registry.launchers?.cpu), Object.keys(registry.launchers || {}).join(','));

  fs.writeFileSync(path.join(launcherDir, 'preset-overrides.json'), JSON.stringify({
    ini_path: iniPath,
    global: { 'ctx-size': 65536, 'cache-type-k': 'q8_0' },
    models: { Example: { id: 'Example-64K', params: { 'batch-size': 512 } } },
  }));
  const rebuilt = hub(['--fix-moe', '--yes']);
  must('the generator writes the Router ini for the configured model',
    rebuilt.status === 0 && fs.existsSync(iniPath),
    `${rebuilt.status}: ${(rebuilt.stdout || rebuilt.stderr).split('\n').slice(-3).join(' | ')}`);

  const previewData = JSON.parse(hub(['--params-preview', '--json']).stdout);
  must('the payload reports the model it was configured with',
    previewData.models?.[0]?.rel === 'Example', JSON.stringify(previewData.models?.[0]?.id));

  // -------------------------------------------------- start the real server
  child = spawn(process.execPath, [path.join(installed, 'bin', 'serve.mjs'),
    '--root', launcherRoot, '--port', '0', '--no-open', '--allow-writes'], {
    cwd: root, env: { ...process.env, LAUNCHER_DIR: '', CHAT_DIR: '' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const started = await waitForUrl(child);
  const token = new URL(started.url).searchParams.get('token');
  const base = started.url.split('/?')[0];
  must('the server prints a tokenised loopback URL', Boolean(token) && base.startsWith('http://127.0.0.1:'), base);

  const get = (route, init = {}) => fetch(`${base}${route}`, init);

  const shell = await get('/');
  const shellText = await shell.text();
  must('the panel shell is served without a token', shell.status === 200 && shellText.includes('<div id="root"'),
    `HTTP ${shell.status}, ${shellText.length} bytes`);
  const bundle = await get('/panel.js');
  const bundleText = await bundle.text();
  must('the panel bundle is derived from the shipped client',
    bundle.status === 200 && bundleText.length > 10000, `${bundleText.length} bytes`);

  const anonymous = await get('/api/dsh-llamacpp/status');
  must('an API call without the token is refused', anonymous.status === 401, `HTTP ${anonymous.status}`);

  const authed = { headers: { 'x-llamacpp-token': token } };
  const status = await get('/api/dsh-llamacpp/status', authed);
  const statusBody = await status.json();
  must('status answers with capabilities',
    status.status === 200 && statusBody.ok === true && Boolean(statusBody.status?.capabilities),
    `HTTP ${status.status}`);

  const crossOrigin = await get('/api/dsh-llamacpp/status', {
    headers: { 'x-llamacpp-token': token, origin: 'http://evil.example' },
  });
  must('a cross-origin call is refused', crossOrigin.status === 403, `HTTP ${crossOrigin.status}`);

  const missingHeader = await get('/api/dsh-llamacpp/param/plan', {
    method: 'POST', headers: { 'x-llamacpp-token': token }, body: '{}',
  });
  must('a write route without its action header is refused', missingHeader.status === 403, `HTTP ${missingHeader.status}`);

  const plan = await get('/api/dsh-llamacpp/param/plan', {
    method: 'POST',
    headers: { 'x-llamacpp-token': token, 'x-dsh-llamacpp': '1', 'content-type': 'application/json' },
    body: JSON.stringify({ rel: 'Example', key: 'ctx-size', value: 32768 }),
  });
  const planBody = await plan.json();
  must('the installed payload plans a real parameter change',
    plan.status === 200 && planBody.ok === true && planBody.plan?.new === 32768,
    planBody.error || `HTTP ${plan.status}`);
  must('planning writes nothing', fs.readFileSync(path.join(launcherRoot, 'launcher', 'preset-overrides.json'), 'utf8')
    .includes('65536'));

  const apply = await get('/api/dsh-llamacpp/param/apply', {
    method: 'POST',
    headers: { 'x-llamacpp-token': token, 'x-dsh-llamacpp': '1', 'content-type': 'application/json' },
    body: JSON.stringify({
      rel: 'Example', key: 'ctx-size', value: 32768, rebuild: true,
      confirm: { token: planBody.token, expiresAt: planBody.expiresAt, sha: planBody.overridesSha256 },
    }),
  });
  const applyBody = await apply.json();
  must('the installed payload writes and rebuilds the Router ini',
    apply.status === 200 && applyBody.ok === true && applyBody.applied === true,
    applyBody.error || applyBody.code || `HTTP ${apply.status}`);
  must('the rebuild produced the generated ini', fs.existsSync(iniPath) && /\[Example-32K\]/.test(fs.readFileSync(iniPath, 'utf8')));

  const inventory = await get('/api/dsh-llamacpp/inventory', authed);
  const inventoryBody = await inventory.json();
  must('inventory sees the generated ini as up to date',
    inventory.status === 200 && inventoryBody.ok === true && inventoryBody.ini?.exists === true,
    `HTTP ${inventory.status}`);

  const missing = await get('/api/dsh-llamacpp/does-not-exist', authed);
  must('an unknown route is a plain 404', missing.status === 404, `HTTP ${missing.status}`);

  // -------------------------------------------------- T11–T15: setup + jobs
  const postJson = (route, payload) => get(route, {
    method: 'POST',
    headers: { 'x-llamacpp-token': token, 'x-dsh-llamacpp': '1', 'content-type': 'application/json' },
    body: JSON.stringify(payload ?? {}),
  });
  const waitJob = async (id) => {
    for (let i = 0; i < 300; i += 1) {
      const res = await get(`/api/dsh-llamacpp/jobs/${encodeURIComponent(id)}`, authed);
      const body = await res.json();
      if (body.job && ['succeeded', 'failed', 'cancelled'].includes(body.job.state)) return body.job;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`job ${id} did not settle`);
  };

  const setupBefore = await get('/api/dsh-llamacpp/setup/state', authed);
  const setupBeforeBody = await setupBefore.json();
  must('setup/state answers a 5-step wizard state',
    setupBefore.status === 200 && setupBeforeBody.ok === true && setupBeforeBody.steps?.length === 5,
    `HTTP ${setupBefore.status} next=${setupBeforeBody.nextStep}`);

  const payloadPlan = await postJson('/api/dsh-llamacpp/setup/install-payload', {});
  const payloadPlanBody = await payloadPlan.json();
  must('install-payload dry-run lists entries without writing',
    payloadPlan.status === 200 && payloadPlanBody.dryRun === true && payloadPlanBody.applied === false
      && fs.existsSync(path.join(launcherRoot, 'launcher', '.payload.json')) === false,
    `entries=${payloadPlanBody.entries?.length}`);
  must('a launcher bat regenerated by the payload is reported as a conflict, not silently overwritten',
    Array.isArray(payloadPlanBody.conflicts) && payloadPlanBody.conflicts.some((entry) => entry.name === 'start-CPU-Toolcall-Launcher.bat'),
    `conflicts=${(payloadPlanBody.conflicts || []).map((entry) => entry.name).join(',')}`);

  const conflictJob = await postJson('/api/dsh-llamacpp/setup/install-payload', { apply: true });
  const conflictJobBody = await conflictJob.json();
  must('install-payload apply queues a job',
    conflictJob.status === 200 && conflictJobBody.ok === true && Boolean(conflictJobBody.job?.id), conflictJobBody.error || '');
  const conflictDone = await waitJob(conflictJobBody.job.id);
  must('an unforced payload install fails with payload_conflict and writes no record',
    conflictDone.state === 'failed' && conflictDone.error?.code === 'payload_conflict'
      && fs.existsSync(path.join(launcherRoot, 'launcher', '.payload.json')) === false,
    conflictDone.error?.code || conflictDone.state);

  const forcedJob = await postJson('/api/dsh-llamacpp/setup/install-payload', { apply: true, force: true });
  const forcedJobBody = await forcedJob.json();
  const forcedDone = await waitJob(forcedJobBody.job.id);
  const backupDirs = fs.readdirSync(path.join(launcherRoot, 'launcher', 'backup')).filter((name) => name.startsWith('payload-'));
  must('a forced payload install backs up the conflict and records .payload.json',
    forcedDone.state === 'succeeded' && fs.existsSync(path.join(launcherRoot, 'launcher', '.payload.json')) && backupDirs.length > 0,
    `backup=${backupDirs.length} ${forcedDone.error?.message || ''}`);

  const setupAfter = await (await get('/api/dsh-llamacpp/setup/state', authed)).json();
  must('setup/state probes the installed payload contract as compatible',
    setupAfter.ok === true && setupAfter.payload?.installed === true && setupAfter.payload?.contract?.compatible === true,
    JSON.stringify(setupAfter.payload?.contract || null).slice(0, 160));

  const updateRes = await postJson('/api/dsh-llamacpp/jobs', { kind: 'apply-update' });
  const updateBody = await updateRes.json();
  must('POST /jobs queues apply-update',
    updateRes.status === 200 && updateBody.ok === true && Boolean(updateBody.job?.id), updateBody.error || '');
  const updateDone = await waitJob(updateBody.job.id);
  must('apply-update runs the launcher with --accept-new and succeeds',
    updateDone.state === 'succeeded', updateDone.error?.message || updateDone.state);
  const jobLog = await (await get(`/api/dsh-llamacpp/jobs/${encodeURIComponent(updateBody.job.id)}/log?tail=30`, authed)).json();
  must('the job log is persisted and readable', jobLog.ok === true && jobLog.lines.length > 0, `${jobLog.lines?.length} lines`);
  let applyStamp = null;
  try { applyStamp = JSON.parse(fs.readFileSync(path.join(launcherRoot, 'launcher', 'backup', '.last-apply.json'), 'utf8')); } catch { /* missing */ }
  must('apply-update writes the content freshness stamp the panel reads',
    Boolean(applyStamp && applyStamp.overridesSha256 && applyStamp.iniPath), JSON.stringify(applyStamp).slice(0, 120));

  const unknownJob = await get('/api/dsh-llamacpp/jobs/no-such-job', authed);
  must('an unknown job id is 404', unknownJob.status === 404, `HTTP ${unknownJob.status}`);
} finally {
  if (child && child.exitCode === null) {
    child.kill();
    await new Promise((resolve) => { child.once('exit', resolve); setTimeout(resolve, 3000); });
  }
  if (keep) {
    console.log(`\nkept: ${root}`);
  } else {
    fs.rmSync(root, { recursive: true, force: true });
    const gone = !fs.existsSync(root);
    record('the clean-room tree is deleted', gone, root);
    if (!gone) process.exitCode = 1;
  }
  const failed = checks.filter((check) => !check.ok);
  console.log(`\n${checks.length - failed.length}/${checks.length} clean-room checks passed`);
  if (failed.length) process.exitCode = 1;
}
