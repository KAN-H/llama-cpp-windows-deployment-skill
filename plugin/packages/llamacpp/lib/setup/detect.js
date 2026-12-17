/**
 * Environment detection for the setup wizard (T11).
 *
 * The wizard must decide, on an empty machine, whether a CUDA or a CPU build
 * applies and whether the machine can even run it. Everything here is
 * read-only: spawn (`nvidia-smi`), statfs, existence checks, TCP probes.
 * Spawned commands are fixed argument lists - nothing from input is ever
 * concatenated into a command line.
 *
 * Every probe degrades to "unknown" instead of throwing: a machine without
 * `nvidia-smi` is a normal CPU machine, not an error.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnCapture } from '../procs.js';
import { tcpProbe } from '../probe.js';
import { L } from '../msg.js';

export const VC_RUNTIME_DLLS = ['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll', 'concrt140.dll'];

/** Free space below this is reported as a warning; the installer's own hard check is separate. */
export const LOW_DISK_GIB = 4;
export const RECOMMENDED_DISK_GIB = 12;

function round(value) {
  return Math.round(Number(value) * 100) / 100;
}

function firstLine(text) {
  return String(text || '').split(/\r?\n/).map((line) => line.trim()).find(Boolean) || '';
}

/**
 * Parse one nvidia-smi CSV row: `name, memory.total, driver_version, compute_cap`.
 * @param {string} stdout
 */
export function parseNvidiaSmi(stdout) {
  const line = String(stdout || '').split(/\r?\n/).map((row) => row.trim()).find(Boolean);
  if (!line) return null;
  const parts = line.split(',').map((part) => part.trim());
  const name = parts[0] || '';
  if (!name) return null;
  const vram = Number(parts[1]);
  return {
    vendor: 'nvidia',
    name,
    vramMiB: Number.isFinite(vram) ? vram : null,
    driver: parts[2] || null,
    computeCap: parts[3] || null,
  };
}

/**
 * @param {{ run?: Function, timeoutMs?: number }} [options]
 * @returns {Promise<{ gpu: object|null, error?: string }>}
 */
export async function probeNvidia({ run = spawnCapture, timeoutMs = 8000 } = {}) {
  let result;
  try {
    result = await run('nvidia-smi', [
      '--query-gpu=name,memory.total,driver_version,compute_cap',
      '--format=csv,noheader,nounits',
    ], timeoutMs);
  } catch (error) {
    return { gpu: null, error: String(error?.message ?? error) };
  }
  if (result.status !== 0) {
    return { gpu: null, error: firstLine(result.stderr) || `nvidia-smi exited ${result.status}` };
  }
  const gpu = parseNvidiaSmi(result.stdout);
  return gpu ? { gpu } : { gpu: null, error: 'nvidia-smi returned no parseable row' };
}

/**
 * A fresh Windows image has no MSVC runtime; llama.cpp's prebuilt binaries then
 * die at load with 0xC0000135. Checking the DLLs up front turns a cryptic exit
 * code into an actionable step.
 */
export function checkVcRuntime({ platform = process.platform, systemRoot = process.env.SystemRoot || process.env.WINDIR || '' } = {}) {
  if (platform !== 'win32') return { applicable: false, present: true, missing: [] };
  const dir = path.join(systemRoot || 'C:\\Windows', 'System32');
  const missing = VC_RUNTIME_DLLS.filter((dll) => !fs.existsSync(path.join(dir, dll)));
  return { applicable: true, present: missing.length === 0, missing, checkedIn: dir };
}

function existingDir(dir) {
  let current = path.resolve(dir || process.cwd());
  for (let i = 0; i < 40; i += 1) {
    try {
      if (fs.statSync(current).isDirectory()) return current;
    } catch { /* walk up */ }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

/**
 * @param {string} dir
 * @param {{ statfs?: Function }} [deps]
 */
export function checkDisk(dir, { statfs = typeof fs.statfsSync === 'function' ? fs.statfsSync : null } = {}) {
  const target = existingDir(dir) || process.cwd();
  if (typeof statfs !== 'function') {
    return { ok: false, error: 'fs.statfsSync is unavailable on this Node runtime', path: target };
  }
  try {
    const stat = statfs(target);
    const blockSize = Number(stat.bsize);
    const totalBytes = Number(stat.blocks) * blockSize;
    const freeBytes = Number(stat.bavail) * blockSize;
    return {
      ok: true,
      path: target,
      totalGiB: round(totalBytes / 1024 ** 3),
      freeGiB: round(freeBytes / 1024 ** 3),
      freeBytes,
    };
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error), path: target };
  }
}

/**
 * @param {Record<string, number>} ports
 * @param {{ probePort?: Function }} [deps]
 */
export async function checkPorts(ports, { probePort = tcpProbe } = {}) {
  const entries = Object.entries(ports || {}).filter(([, port]) => Number.isInteger(port) && port > 0 && port < 65536);
  const results = await Promise.all(entries.map(async ([key, port]) => {
    try {
      const probe = await probePort(port, { timeoutMs: 400 });
      return [key, { port, listening: probe.listening === true }];
    } catch (error) {
      return [key, { port, listening: false, error: String(error?.message ?? error) }];
    }
  }));
  return Object.fromEntries(results);
}

/**
 * @param {{
 *   launcherRoot?: string,
 *   ports?: Record<string, number>,
 *   run?: Function,
 *   probePort?: Function,
 *   statfs?: Function,
 *   platform?: string,
 *   systemRoot?: string,
 *   timeoutMs?: number,
 * }} [options]
 */
export async function detectEnvironment(options = {}) {
  const {
    launcherRoot = '',
    ports = {},
    run = spawnCapture,
    probePort = tcpProbe,
    statfs,
    platform = process.platform,
    systemRoot,
    timeoutMs = 8000,
  } = options;

  const cpus = os.cpus() || [];
  const nvidia = await probeNvidia({ run, timeoutMs });
  const vcRuntime = checkVcRuntime({ platform, systemRoot });
  const disk = checkDisk(launcherRoot || process.cwd(), statfs ? { statfs } : {});
  const portState = await checkPorts(ports, probePort ? { probePort } : {});
  const gpu = nvidia.gpu;
  const recommendation = gpu
    ? { variant: 'cuda', reason: L("{0}（CUDA 驱动 {1}）", [gpu.name, gpu.driver || L("未知")]) }
    : { variant: 'cpu', reason: L("未检测到 NVIDIA GPU（nvidia-smi 不可用），使用 CPU 构建") };

  const warnings = [];
  if (vcRuntime.applicable && !vcRuntime.present) {
    warnings.push({
      code: 'vc_runtime_missing',
      message: L("缺少 MSVC 运行库（{0}）：llama-server.exe 会以 0xC0000135 退出", [vcRuntime.missing.join(', ')]),
      hint: L("安装官方 VC++ Redistributable x64：https://aka.ms/vs/17/release/vc_redist.x64.exe（静默参数 /install /quiet /norestart）"),
    });
  }
  if (disk.ok && disk.freeGiB < LOW_DISK_GIB) {
    warnings.push({
      code: 'disk_low',
      message: L("目标磁盘剩余 {0} GiB，低于 {1} GiB", [disk.freeGiB, LOW_DISK_GIB]),
      hint: L("清理 {0} 所在磁盘，或把部署目录换到空间更大的盘", [disk.path]),
    });
  } else if (disk.ok && disk.freeGiB < RECOMMENDED_DISK_GIB) {
    warnings.push({
      code: 'disk_tight',
      message: L("目标磁盘剩余 {0} GiB，安装 llama.cpp 建议至少 {1} GiB", [disk.freeGiB, RECOMMENDED_DISK_GIB]),
    });
  }
  if (portState.router?.listening) {
    warnings.push({
      code: 'router_port_busy',
      message: L("Router 端口 {0} 已被占用", [portState.router.port]),
      hint: L("如果它不是本插件启动的 Router，请先停止占用进程或在配置里改端口"),
    });
  }

  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    platform,
    arch: os.arch(),
    cpu: { model: (cpus[0]?.model || '').trim() || null, logical: cpus.length },
    memoryGiB: round(os.totalmem() / 1024 ** 3),
    gpu,
    cuda: { available: Boolean(gpu), vendor: gpu ? 'nvidia' : null, error: nvidia.error || null },
    vcRuntime,
    disk,
    ports: portState,
    recommendation,
    warnings,
  };
}
