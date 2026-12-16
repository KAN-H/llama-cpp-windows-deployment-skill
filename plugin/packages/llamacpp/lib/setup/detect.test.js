import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  checkDisk, checkPorts, checkVcRuntime, detectEnvironment, parseNvidiaSmi, probeNvidia,
} from './detect.js';

const GiB = 1024 ** 3;
const okRun = (stdout) => async () => ({ status: 0, stdout, stderr: '' });
const failRun = async () => ({ status: 1, stdout: '', stderr: 'nvidia-smi: not found' });

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-detect-'));
}

test('nvidia-smi rows parse into name, VRAM, driver and compute capability', () => {
  const gpu = parseNvidiaSmi('NVIDIA GeForce RTX 5060 Ti, 16376, 610.62, 12.0\n');
  assert.deepEqual(gpu, {
    vendor: 'nvidia', name: 'NVIDIA GeForce RTX 5060 Ti', vramMiB: 16376,
    driver: '610.62', computeCap: '12.0',
  });
  assert.equal(parseNvidiaSmi(''), null);
  assert.equal(parseNvidiaSmi('   \n'), null);
});

test('probeNvidia reports absence as data instead of throwing', async () => {
  const missing = await probeNvidia({ run: failRun });
  assert.equal(missing.gpu, null);
  assert.match(missing.error, /not found/);

  const throwing = await probeNvidia({ run: async () => { throw new Error('spawn ENOENT'); } });
  assert.equal(throwing.gpu, null);
  assert.match(throwing.error, /ENOENT/);
});

test('a machine without an NVIDIA GPU is recommended the CPU build', async () => {
  const env = await detectEnvironment({
    launcherRoot: os.tmpdir(),
    ports: { router: 8082, cpu: 8086 },
    run: failRun,
    probePort: async () => ({ listening: false }),
    statfs: () => ({ bsize: 4096, blocks: 100 * 1024 * 1024, bavail: 40 * 1024 * 1024 }),
    platform: 'linux',
  });
  assert.equal(env.gpu, null);
  assert.equal(env.recommendation.variant, 'cpu');
  assert.equal(env.cuda.available, false);
  assert.equal(env.ports.router.listening, false);
  assert.deepEqual(env.warnings, []);
});

test('an NVIDIA GPU makes the recommendation CUDA and keeps its driver', async () => {
  const env = await detectEnvironment({
    launcherRoot: os.tmpdir(),
    run: okRun('NVIDIA GeForce RTX 5060 Ti, 16376, 610.62, 12.0\n'),
    probePort: async () => ({ listening: false }),
    statfs: () => ({ bsize: 4096, blocks: 100 * 1024 * 1024, bavail: 40 * 1024 * 1024 }),
    platform: 'linux',
  });
  assert.equal(env.recommendation.variant, 'cuda');
  assert.equal(env.gpu.driver, '610.62');
  assert.equal(env.gpu.computeCap, '12.0');
});

test('missing VC runtime DLLs are reported with an actionable hint', async () => {
  const root = tempDir();
  try {
    fs.mkdirSync(path.join(root, 'System32'), { recursive: true });
    fs.writeFileSync(path.join(root, 'System32', 'vcruntime140.dll'), '');
    const vc = checkVcRuntime({ platform: 'win32', systemRoot: root });
    assert.equal(vc.present, false);
    assert.deepEqual(vc.missing, ['vcruntime140_1.dll', 'msvcp140.dll', 'concrt140.dll']);

    const env = await detectEnvironment({
      launcherRoot: os.tmpdir(), run: failRun, platform: 'win32', systemRoot: root,
      probePort: async () => ({ listening: false }),
      statfs: () => ({ bsize: 4096, blocks: 100 * 1024 * 1024, bavail: 40 * 1024 * 1024 }),
    });
    const warning = env.warnings.find((item) => item.code === 'vc_runtime_missing');
    assert.ok(warning, JSON.stringify(env.warnings));
    assert.match(warning.hint, /vc_redist\.x64\.exe/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('low disk and a busy router port surface as warnings', async () => {
  const env = await detectEnvironment({
    launcherRoot: os.tmpdir(),
    ports: { router: 8082 },
    run: failRun,
    probePort: async (port) => ({ listening: port === 8082 }),
    statfs: () => ({ bsize: 4096, blocks: 10 * 1024 * 1024, bavail: 0.5 * 1024 * 1024 }),
    platform: 'linux',
  });
  const codes = env.warnings.map((item) => item.code);
  assert.ok(codes.includes('disk_low'), JSON.stringify(codes));
  assert.ok(codes.includes('router_port_busy'), JSON.stringify(codes));
  assert.equal(env.ports.router.listening, true);
});

test('disk check degrades to ok:false when statfs is unavailable or throws', () => {
  const none = checkDisk(os.tmpdir(), { statfs: null });
  assert.equal(none.ok, false);
  const broken = checkDisk(os.tmpdir(), { statfs: () => { throw new Error('EACCES'); } });
  assert.equal(broken.ok, false);
  assert.match(broken.error, /EACCES/);

  const good = checkDisk(os.tmpdir(), { statfs: () => ({ bsize: 4096, blocks: 25 * 1024 * 1024, bavail: 12.5 * 1024 * 1024 }) });
  assert.equal(good.ok, true);
  assert.equal(good.totalGiB, 100);
  assert.equal(good.freeGiB, 50);
});

test('port probing covers every configured port and ignores invalid ones', async () => {
  const seen = [];
  const state = await checkPorts({ router: 8082, cpu: 8086, bogus: 0, text: 'x' }, {
    probePort: async (port) => { seen.push(port); return { listening: port === 8086 }; },
  });
  assert.deepEqual(seen.sort(), [8082, 8086]);
  assert.equal(state.router.listening, false);
  assert.equal(state.cpu.listening, true);
  assert.equal(state.bogus, undefined);
});

test('checkDisk measures an existing ancestor when the target does not exist yet', () => {
  const missing = path.join(os.tmpdir(), 'llamacpp-detect-does-not-exist-yet', 'nested');
  const disk = checkDisk(missing, { statfs: () => ({ bsize: 4096, blocks: GiB / 4096 * 10, bavail: GiB / 4096 * 5 }) });
  assert.equal(disk.ok, true);
  assert.equal(disk.freeGiB, 5);
  assert.ok(fs.existsSync(disk.path));
});
