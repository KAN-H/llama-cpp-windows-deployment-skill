/**
 * Source-build toolchain detection and command construction (T14).
 *
 * The build path is the advanced alternative to the prebuilt zip. The part
 * that broke people in practice is environment activation: `vcvars64.bat` must
 * run in the SAME cmd.exe process as cmake, otherwise the MSVC environment is
 * gone before cmake starts. So we only ever build one command line:
 *
 *   cmd.exe /d /s /c "call "<vcvars64.bat>" >nul && cmake -S ... -B ... && cmake --build ..."
 *
 * and spawn it once. Detection is read-only and reports missing tools with the
 * exact component to install instead of a generic failure.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnCapture } from '../procs.js';
import { L } from '../msg.js';

function firstLine(text) {
  return String(text || '').split(/\r?\n/).map((line) => line.trim()).find(Boolean) || '';
}

/** Convert a compute capability like "12.0" to CMake's architecture token "120". */
export function cudaArchitecture(computeCap) {
  const text = String(computeCap || '').trim();
  const match = /^(\d+)\.(\d+)$/.exec(text);
  if (match) return `${match[1]}${match[2]}`;
  // Already in CMake form ("120"); reject words like "native".
  if (/^\d{2,3}$/.test(text)) return text;
  return null;
}

/** Find `vcvars64.bat` through vswhere, falling back to the standard VS 2022 layout. */
async function findVisualStudio({ run, env, platform }) {
  if (platform !== 'win32') return null;
  const pf86 = env['ProgramFiles(x86)'] || env.ProgramFiles || 'C:\\Program Files (x86)';
  const vswhere = path.join(pf86, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  if (fs.existsSync(vswhere)) {
    const result = await run(vswhere, [
      '-latest', '-products', '*',
      '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
      '-property', 'installationPath',
    ], 15000);
    const installPath = firstLine(result.stdout);
    if (result.status === 0 && installPath) {
      const vcvars64 = path.join(installPath, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat');
      if (fs.existsSync(vcvars64)) return { installPath, vcvars64 };
    }
  }
  const roots = [env.ProgramFiles || 'C:\\Program Files', pf86];
  for (const root of roots) {
    const base = path.join(root, 'Microsoft Visual Studio', '2022');
    let editions = [];
    try { editions = fs.readdirSync(base); } catch { continue; }
    for (const edition of editions) {
      const vcvars64 = path.join(base, edition, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat');
      if (fs.existsSync(vcvars64)) return { installPath: path.join(base, edition), vcvars64 };
    }
  }
  return null;
}

async function findTool({ candidates, run, versionArgs = ['--version'], parse }) {
  for (const candidate of candidates) {
    if (candidate.includes(path.sep) && !fs.existsSync(candidate)) continue;
    let result;
    try {
      result = await run(candidate, versionArgs, 15000);
    } catch { continue; }
    if (result.status === 0) {
      const text = `${result.stdout || ''}\n${result.stderr || ''}`;
      return { found: true, path: candidate, version: parse ? parse(text) : firstLine(text) };
    }
  }
  return { found: false, path: null, version: null };
}

/**
 * @param {{ run?: Function, env?: NodeJS.ProcessEnv, platform?: string, variant?: 'cpu'|'cuda' }} [options]
 */
export async function detectToolchain(options = {}) {
  const {
    run = spawnCapture,
    env = process.env,
    platform = process.platform,
    variant = 'cpu',
  } = options;

  const vs = await findVisualStudio({ run, env, platform });
  const vsExtras = vs ? path.join(vs.installPath, 'Common7', 'IDE', 'CommonExtensions', 'Microsoft', 'CMake') : '';
  const cmakeCandidates = [
    'cmake',
    vsExtras ? path.join(vsExtras, 'CMake', 'bin', 'cmake.exe') : null,
  ].filter(Boolean);
  const ninjaCandidates = [
    'ninja',
    vsExtras ? path.join(vsExtras, 'Ninja', 'ninja.exe') : null,
  ].filter(Boolean);
  const cudaRoot = env.CUDA_PATH || '';
  const nvcc = await findTool({
    candidates: ['nvcc', cudaRoot ? path.join(cudaRoot, 'bin', 'nvcc.exe') : null].filter(Boolean),
    run,
    parse: (text) => /release\s+([\d.]+)/i.exec(text)?.[1] || firstLine(text),
  });
  const cmake = await findTool({
    candidates: cmakeCandidates,
    run,
    parse: (text) => /cmake version\s+([^\s]+)/i.exec(text)?.[1] || firstLine(text),
  });
  const ninja = await findTool({
    candidates: ninjaCandidates,
    run,
    parse: (text) => firstLine(text),
  });
  const git = await findTool({
    candidates: ['git'],
    run,
    parse: (text) => /git version\s+([^\s]+)/i.exec(text)?.[1] || firstLine(text),
  });

  const missing = [];
  const hints = [];
  if (!vs) {
    missing.push('vs');
    hints.push(L("缺少 Visual Studio 2022 C++ 工具链：安装 VS 2022 Build Tools 并勾选「使用 C++ 的桌面开发」（或安装 VS Community）。"));
  }
  if (!cmake.found) {
    missing.push('cmake');
    hints.push(L("缺少 CMake：安装 CMake 并加入 PATH，或在 Visual Studio Installer 勾选「用于 Windows 的 C++ CMake 工具」。"));
  }
  if (!ninja.found) {
    missing.push('ninja');
    hints.push(L("缺少 Ninja：安装 Ninja 并加入 PATH（VS 的 CMake 工具组件自带 ninja.exe）。"));
  }
  if (variant === 'cuda' && !nvcc.found) {
    missing.push('cuda');
    hints.push(L("选择了 CUDA 构建但找不到 nvcc：安装 CUDA Toolkit 13.x 并确保 bin 目录在 PATH（或设置 CUDA_PATH）。"));
  }
  return {
    ok: missing.length === 0,
    platform,
    variant,
    vs: vs ? { found: true, ...vs } : { found: false },
    cmake,
    ninja,
    cuda: nvcc,
    git,
    missing,
    hints,
  };
}

/**
 * Build the one cmd.exe line that activates vcvars64 and runs configure+build
 * in the same process.
 * @param {{
 *   variant: 'cpu'|'cuda', arch?: string|null, sourceDir: string, buildDir: string,
 *   vcvars64: string, jobs?: number,
 * }} options
 */
export function buildCommandLine(options) {
  const { variant, arch, sourceDir, buildDir, vcvars64, jobs = 0 } = options;
  if (!sourceDir || !buildDir) throw new Error('sourceDir and buildDir are required');
  if (!vcvars64) throw new Error('vcvars64 is required');
  const cmakeArgs = [
    '-S', `"${path.resolve(sourceDir)}"`,
    '-B', `"${path.resolve(buildDir)}"`,
    '-G', 'Ninja',
    '-DCMAKE_BUILD_TYPE=Release',
    '-DLLAMA_BUILD_TESTS=OFF',
    '-DLLAMA_BUILD_EXAMPLES=OFF',
    '-DLLAMA_BUILD_SERVER=ON',
    '-DLLAMA_CURL=OFF',
  ];
  if (variant === 'cuda') {
    const token = cudaArchitecture(arch) || 'native';
    cmakeArgs.push('-DGGML_CUDA=ON', `-DCMAKE_CUDA_ARCHITECTURES=${token}`);
  } else {
    cmakeArgs.push('-DGGML_CUDA=OFF');
  }
  const parallel = Number.isFinite(Number(jobs)) && Number(jobs) > 0 ? ` -j ${Math.trunc(Number(jobs))}` : '';
  return `call "${path.resolve(vcvars64)}" >nul && cmake ${cmakeArgs.join(' ')} && cmake --build "${path.resolve(buildDir)}" --config Release --target llama-server${parallel}`;
}

/** Locate the freshly built llama-server.exe (Ninja puts it in <build>/bin). */
export function findBuiltServer(buildDir) {
  const candidates = [
    path.join(buildDir, 'bin', 'llama-server.exe'),
    path.join(buildDir, 'bin', 'Release', 'llama-server.exe'),
    path.join(buildDir, 'Release', 'llama-server.exe'),
    path.join(buildDir, 'llama-server.exe'),
  ];
  return candidates.find((file) => fs.existsSync(file)) || null;
}
