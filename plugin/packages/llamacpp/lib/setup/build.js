/**
 * Source build body (T14) for the `build-llamacpp` job, plus the "import an
 * existing llama-server.exe" fallback.
 *
 * The actual process spawn lives in `runBuildCommand`, which streams output to
 * the job log and kills the whole process tree on abort (cmake -> ninja ->
 * cl.exe would otherwise keep the build dir locked after a cancel).
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnCapture } from '../procs.js';
import { setupError, verifyServerBinary } from './install-llamacpp.js';
import { buildCommandLine, detectToolchain, findBuiltServer } from './toolchain.js';
import { L } from '../msg.js';

/** Kill a pid and its descendants. Only ever called with a pid we spawned. */
export function killProcessTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 15000 });
  } else {
    try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
  }
}

/**
 * Run one command, stream its output line by line, and kill the tree on abort.
 * @param {string} command
 * @param {string[]} args
 * @param {{ signal?: AbortSignal, onLine?: (line: string) => void, killTree?: (pid: number) => void, timeoutMs?: number }} [options]
 */
export function runBuildCommand(command, args, options = {}) {
  const { signal, onLine = () => {}, killTree = killProcessTree, timeoutMs = 0 } = options;
  return new Promise((resolve) => {
    if (signal?.aborted) { resolve({ status: null, stdout: '', stderr: '', aborted: true }); return; }
    let child;
    try {
      // cmd.exe must receive the /c line verbatim: Node's default argument
      // quoting turns the inner `"C:\Program Files\...\vcvars64.bat"` into
      // `\"...\"`, which cmd cannot resolve.
      const verbatim = process.platform === 'win32' && /(?:^|[\\/])cmd(?:\.exe)?$/i.test(command);
      child = spawn(command, args, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: false,
        windowsVerbatimArguments: verbatim,
      });
    } catch (error) {
      resolve({ status: -1, stdout: '', stderr: String(error?.message ?? error), aborted: false });
      return;
    }
    let stdout = '';
    let stderr = '';
    let aborted = false;
    let settled = false;
    const absorb = (chunk, isErr) => {
      const text = String(chunk);
      if (isErr) { if (stderr.length < 512 * 1024) stderr += text; } else if (stdout.length < 1024 * 1024) stdout += text;
      for (const line of text.split(/\r?\n/)) {
        if (line.trim()) onLine(line.trim());
      }
    };
    child.stdout?.on('data', (chunk) => absorb(chunk, false));
    child.stderr?.on('data', (chunk) => absorb(chunk, true));
    const onAbort = () => {
      aborted = true;
      try { killTree(child.pid); } catch { /* already gone */ }
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = timeoutMs > 0 ? setTimeout(() => { aborted = true; try { killTree(child.pid); } catch { /* gone */ } }, timeoutMs) : null;
    const finish = (status, error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve({ status: typeof status === 'number' ? status : -1, stdout, stderr: error ? `${stderr}${error.message}` : stderr, aborted });
    };
    child.on('error', (error) => finish(-1, error));
    child.on('close', (code) => finish(code));
  });
}

function copyBinaries(fromDir, toDir) {
  if (path.resolve(fromDir).toLowerCase() === path.resolve(toDir).toLowerCase()) return 0;
  fs.mkdirSync(toDir, { recursive: true });
  let count = 0;
  for (const entry of fs.readdirSync(fromDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    fs.copyFileSync(path.join(fromDir, entry.name), path.join(toDir, entry.name));
    count += 1;
  }
  return count;
}

/**
 * Copy an existing llama-server.exe (and its DLLs) into the deployment root.
 * The fallback for a machine that built llama.cpp by hand already.
 * @param {{ from: string, launcherRoot: string }} input
 * @param {{ run?: Function }} [deps]
 */
export async function importExistingServer(input, deps = {}) {
  const { from, launcherRoot } = input;
  if (!launcherRoot) throw setupError('launcher_root_missing', L("没有配置部署目录（launcherRoot）"));
  if (!from) throw setupError('bad_request', L("缺少 from（已有 llama-server.exe 或其所在目录）"));
  let source = path.resolve(from);
  try {
    if (fs.statSync(source).isDirectory()) source = path.join(source, 'llama-server.exe');
  } catch {
    throw setupError('import_missing', L("找不到要导入的 llama-server.exe：{0}", [from]), {
      hint: L("确认路径存在；如果是目录，目录里应当有 llama-server.exe 与同目录 DLL。"),
    });
  }
  if (path.basename(source).toLowerCase() !== 'llama-server.exe' || !fs.existsSync(source)) {
    throw setupError('import_missing', L("不是有效的 llama-server.exe：{0}", [source]), {
      hint: L("传入 llama-server.exe 的完整路径，或包含它的目录。"),
    });
  }
  const files = copyBinaries(path.dirname(source), launcherRoot);
  const verify = deps.verify || verifyServerBinary;
  const verified = await verify({ serverExe: path.join(launcherRoot, 'llama-server.exe'), run: deps.run || spawnCapture });
  return {
    ok: true,
    importedFrom: source,
    files,
    dir: launcherRoot,
    version: verified.versionLine,
    fingerprint: verified.fingerprint,
  };
}

/**
 * Build llama.cpp from source and install the resulting server into launcherRoot.
 * @param {{
 *   launcherRoot: string,
 *   input?: { sourceDir?: string, buildDir?: string, variant?: 'cpu'|'cuda', arch?: string, jobs?: number, importFrom?: string },
 *   signal?: AbortSignal,
 *   progress?: (value: object) => void,
 *   log?: (line: string) => void,
 * }} job
 * @param {object} [deps]
 */
export async function buildLlamaCpp(job, deps = {}) {
  const { launcherRoot, input = {}, signal, progress = () => {}, log = () => {} } = job;
  if (!launcherRoot) throw setupError('launcher_root_missing', L("没有配置部署目录（launcherRoot）"));
  if (signal?.aborted) throw setupError('cancelled', L("构建已取消"));

  if (input.importFrom) {
    progress({ phase: 'import', pct: 50 });
    const imported = await importExistingServer({ from: input.importFrom, launcherRoot }, deps);
    progress({ phase: 'done', pct: 99 });
    return { ...imported, source: 'imported' };
  }

  const sourceDir = input.sourceDir ? path.resolve(input.sourceDir) : '';
  if (!sourceDir || !fs.existsSync(path.join(sourceDir, 'CMakeLists.txt'))) {
    throw setupError('source_missing', L("找不到 llama.cpp 源码目录（需要含 CMakeLists.txt）：{0}", [sourceDir || L("(空)")]), {
      hint: L("下载 llama.cpp 源码（git clone https://github.com/ggml-org/llama.cpp 或源码压缩包）后传入 sourceDir；也可以传 importFrom 直接导入已有的 llama-server.exe。"),
    });
  }
  const variant = input.variant === 'cuda' ? 'cuda' : 'cpu';

  progress({ phase: 'toolchain', pct: 8 });
  const detect = deps.detectToolchain || detectToolchain;
  const toolchain = await detect({ variant, run: deps.run });
  if (!toolchain.ok) {
    throw setupError('toolchain_missing', L("缺少构建工具：{0}", [toolchain.missing.join(', ')]), {
      missing: toolchain.missing,
      hints: toolchain.hints,
      hint: toolchain.hints.join(' '),
    });
  }
  log(`toolchain: vs=${toolchain.vs.vcvars64} cmake=${toolchain.cmake.version} ninja=${toolchain.ninja.version}`
    + (variant === 'cuda' ? ` cuda=${toolchain.cuda.version}` : ''));

  const buildDir = input.buildDir ? path.resolve(input.buildDir) : path.join(os.tmpdir(), `llamacpp-build-${Date.now().toString(36)}`);
  fs.mkdirSync(buildDir, { recursive: true });
  const commandLine = buildCommandLine({
    variant,
    arch: input.arch,
    sourceDir,
    buildDir,
    vcvars64: toolchain.vs.vcvars64,
    jobs: input.jobs,
  });
  log(`build command: ${commandLine}`);
  progress({ phase: 'configure+build', pct: 15 });

  const runner = deps.runBuild || runBuildCommand;
  const result = await runner('cmd.exe', ['/d', '/s', '/c', commandLine], {
    signal,
    killTree: deps.killTree,
    onLine: (line) => { log(line); },
  });
  if (result.aborted || signal?.aborted) throw setupError('cancelled', L("构建已取消（已终止进程树）"));
  if (result.status !== 0) {
    const tail = `${result.stderr || ''}\n${result.stdout || ''}`.split(/\r?\n/).filter(Boolean).slice(-5).join('\n');
    throw setupError('build_failed', L("cmake 构建失败（exit {0}）", [result.status]), {
      hint: L("查看作业日志定位原因（常见：缺少 VS 组件、CUDA 架构不匹配、磁盘空间不足）。"),
      tail,
    });
  }

  progress({ phase: 'install', pct: 88 });
  const built = (deps.findBuiltServer || findBuiltServer)(buildDir);
  if (!built) {
    throw setupError('build_output_missing', L("构建结束但找不到 llama-server.exe（在 {0} 下）", [buildDir]), {
      hint: L("确认 CMake 参数包含 -DLLAMA_BUILD_SERVER=ON；或查看作业日志里的编译错误。"),
    });
  }
  const files = copyBinaries(path.dirname(built), launcherRoot);
  log(`installed ${files} files into ${launcherRoot}`);

  progress({ phase: 'verify', pct: 94 });
  const verify = deps.verify || verifyServerBinary;
  const verified = await verify({ serverExe: path.join(launcherRoot, 'llama-server.exe'), run: deps.verifyRun || spawnCapture });
  log(`verified: ${verified.versionLine}`);
  return {
    ok: true,
    source: 'build',
    variant,
    buildDir,
    files,
    dir: launcherRoot,
    version: verified.versionLine,
    fingerprint: verified.fingerprint,
  };
}
