/**
 * Prebuilt llama.cpp installer (T11) — the body of the `download-llamacpp` job.
 *
 * Steps: detect -> pick release -> select asset(s) -> check disk -> download
 * (with progress) -> verify size/sha256 -> extract -> verify `--version` and a
 * `--help` fingerprint -> return what was installed.
 *
 * Failure modes that matter on an empty machine each get their own code and a
 * concrete next step:
 *   - offline / proxy blocked        -> network_error (with the asset URL)
 *   - not enough free disk           -> disk_full
 *   - upstream renamed the asset     -> asset_not_found (from release.js)
 *   - fresh Windows missing MSVC CRT -> runtime_missing (0xC0000135)
 *
 * All side-effecting dependencies are injectable so the tests never touch the
 * network or a real zip.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { spawnCapture } from '../procs.js';
import { detectEnvironment } from './detect.js';
import { fetchReleases, mirrorUrl, pickLatestBuildRelease, selectReleaseAssets, buildNumberOf } from './release.js';
import { L } from '../msg.js';

const GiB = 1024 ** 3;
/** Free space we insist on before downloading: zips + extracted tree + headroom. */
export const DISK_HEADROOM_BYTES = 600 * 1024 * 1024;
export const DISK_FACTOR = 3;

const DLL_NOT_FOUND_CODES = new Set([-1073741515, 3221225781]);
const VC_REDIST_URL = 'https://aka.ms/vs/17/release/vc_redist.x64.exe';

export function setupError(code, message, extra = {}) {
  const error = new Error(message);
  error.code = code;
  Object.assign(error, extra);
  return error;
}

export function sha256File(file) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(file));
  return hash.digest('hex');
}

function firstLine(text) {
  return String(text || '').split(/\r?\n/).map((line) => line.trim()).find(Boolean) || '';
}

function abortError() {
  const error = new Error('aborted');
  error.name = 'AbortError';
  return error;
}

/**
 * Stream one URL to `dest`. Returns the number of bytes written.
 * @param {string} url
 * @param {string} dest
 * @param {{ fetchImpl?: Function, signal?: AbortSignal, onProgress?: (received: number, total: number) => void }} [options]
 */
export async function downloadToFile(url, dest, options = {}) {
  const { fetchImpl = fetch, signal, onProgress } = options;
  if (typeof fetchImpl !== 'function') throw setupError('network_error', 'fetch is unavailable');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  let response;
  try {
    response = await fetchImpl(url, { redirect: 'follow', signal });
  } catch (error) {
    if (signal?.aborted || error?.name === 'AbortError') throw abortError();
    throw setupError('network_error', L("无法下载 {0}：{1}", [url, String(error?.message ?? error)]), {
      url,
      hint: L("检查网络或代理设置；也可以手工下载该文件，放到部署目录后重试。"),
    });
  }
  if (!response || response.ok !== true || !response.body) {
    throw setupError('network_error', L("下载失败 HTTP {0}：{1}", [response?.status ?? '?', url]), {
      url,
      hint: L("GitHub Release 可能需要代理或镜像；检查网络后重试。"),
    });
  }
  const headerTotal = Number(response.headers?.get?.('content-length')) || 0;
  const total = Number.isFinite(headerTotal) && headerTotal > 0 ? headerTotal : 0;
  let received = 0;
  const progress = new Transform({
    transform(chunk, _encoding, callback) {
      if (signal?.aborted) {
        callback(abortError());
        return;
      }
      received += chunk.length;
      if (typeof onProgress === 'function') {
        try { onProgress(received, total); } catch { /* progress must not break the download */ }
      }
      callback(null, chunk);
    },
  });
  const out = fs.createWriteStream(dest);
  try {
    // pipeline owns stream error propagation: a write failure (EACCES/ENOSPC/EISDIR)
    // rejects here instead of crashing the process through an unhandled 'error' event.
    await pipeline(Readable.fromWeb(response.body), progress, out);
  } catch (error) {
    try { fs.rmSync(dest, { force: true }); } catch { /* best effort */ }
    if (signal?.aborted || error?.name === 'AbortError') throw abortError();
    if (error?.code) throw error;
    throw setupError('network_error', L("下载中断：{0}", [String(error?.message ?? error)]), { url });
  }
  return received;
}

/**
 * @param {string} zip
 * @param {string} destDir
 * @param {{ run?: Function }} [deps]
 */
export async function extractArchive(zip, destDir, { run = spawnCapture } = {}) {
  fs.mkdirSync(destDir, { recursive: true });
  // bsdtar ships in Windows 10 1803+ as tar.exe and reads zip natively.
  const [command, args] = process.platform === 'win32'
    ? ['tar.exe', ['-xf', zip, '-C', destDir]]
    : ['unzip', ['-o', zip, '-d', destDir]];
  const result = await run(command, args, 600000);
  if (result.status !== 0) {
    throw setupError('extract_failed', L("解压失败（exit {0}）：{1}", [result.status, firstLine(result.stderr) || firstLine(result.stdout)]), {
      hint: L("压缩包可能损坏或磁盘空间不足；可删除后重试下载。"),
    });
  }
}

/** Find `llama-server.exe` inside an extracted tree (zips sometimes nest a folder). */
export function findServerExe(root, depth = 3) {
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (entry.isFile() && entry.name.toLowerCase() === 'llama-server.exe') {
      return path.join(root, entry.name);
    }
  }
  if (depth <= 0) return null;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const nested = findServerExe(path.join(root, entry.name), depth - 1);
    if (nested) return nested;
  }
  return null;
}

function copyDirectory(from, to) {
  fs.mkdirSync(to, { recursive: true });
  let count = 0;
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    fs.copyFileSync(path.join(from, entry.name), path.join(to, entry.name));
    count += 1;
  }
  return count;
}

/**
 * Run `--version` and `--help` against an installed binary.
 * @param {{ serverExe: string, run?: Function }} options
 */
export async function verifyServerBinary({ serverExe, run = spawnCapture }) {
  const version = await run(serverExe, ['--version'], 30000);
  const versionText = `${version.stdout || ''}\n${version.stderr || ''}`.trim();
  if (version.status !== 0) {
    if (DLL_NOT_FOUND_CODES.has(version.status) || /0xc0000135|c0000135/i.test(versionText)) {
      throw setupError(
        'runtime_missing',
        L("llama-server.exe 无法加载：缺少 MSVC 运行库（0xC0000135 / STATUS_DLL_NOT_FOUND）"),
        {
          hint: L("安装官方 VC++ Redistributable x64（{0}），静默参数 /install /quiet /norestart，然后重试。", [VC_REDIST_URL]),
          exitCode: version.status,
        },
      );
    }
    throw setupError('verify_failed', L("llama-server.exe --version 退出 {0}：{1}", [version.status, firstLine(versionText)]));
  }
  const help = await run(serverExe, ['--help'], 30000);
  const helpText = `${help.stdout || ''}\n${help.stderr || ''}`;
  if (help.status !== 0) {
    throw setupError('verify_failed', L("llama-server.exe --help 退出 {0}：{1}", [help.status, firstLine(helpText)]));
  }
  const fingerprint = {
    modelsPreset: /--models-preset\b/.test(helpText),
    ctxSize: /--ctx-size\b/.test(helpText),
    host: /--host\b/.test(helpText),
    port: /--port\b/.test(helpText),
    metrics: /--metrics\b/.test(helpText),
  };
  if (!fingerprint.modelsPreset || !fingerprint.ctxSize || !fingerprint.host) {
    throw setupError('fingerprint_mismatch', L("llama-server.exe --help 缺少 Router/服务必需参数"), {
      fingerprint,
      hint: L("下载到的可能不是完整的 llama-server 发行包；请检查上游资产或改用手工来源。"),
    });
  }
  const versionLine = versionText.split(/\r?\n/).map((line) => line.trim()).find((line) => /version|build/i.test(line)) || firstLine(versionText);
  return { versionLine, versionText, fingerprint };
}

/**
 * @param {{
 *   launcherRoot: string,
 *   pythonPath?: string,
 *   ports?: Record<string, number>,
 *   input?: { variant?: 'auto'|'cpu'|'cuda', build?: string },
 *   signal?: AbortSignal,
 *   progress?: (value: object) => void,
 *   log?: (line: string) => void,
 * }} job
 * @param {object} [deps]
 */
export async function installLlamaCpp(job, deps = {}) {
  const { launcherRoot, ports = {}, input = {}, signal, progress = () => {}, log = () => {} } = job;
  if (!launcherRoot) throw setupError('launcher_root_missing', L("没有配置部署目录（launcherRoot）"));
  if (signal?.aborted) throw setupError('cancelled', L("安装已取消"));
  const run = deps.run || spawnCapture;
  const fetchImpl = deps.fetchImpl || fetch;
  const mirror = deps.mirror ?? input.githubMirror ?? process.env.LLAMACPP_GH_MIRROR ?? '';

  progress({ phase: 'detect', pct: 4 });
  const env = deps.env || await (deps.detect || (() => detectEnvironment({ launcherRoot, ports, run, probePort: deps.probePort, statfs: deps.statfs })))();
  log(`detected: gpu=${env.gpu ? env.gpu.name : 'none'} variant=${env.recommendation?.variant || 'cpu'} diskFree=${env.disk?.freeGiB ?? '?'}GiB`);

  const requested = input.variant && input.variant !== 'auto' ? input.variant : env.recommendation?.variant || (env.gpu ? 'cuda' : 'cpu');
  if (requested === 'cuda' && !(env.gpu && env.gpu.vendor === 'nvidia')) {
    throw setupError('gpu_required', L("选择了 CUDA 构建，但没有检测到 NVIDIA GPU"), {
      hint: L("改用 CPU 构建（variant: \"cpu\"），或安装 NVIDIA 驱动后重试。"),
    });
  }

  progress({ phase: 'release', pct: 8 });
  let selection;
  try {
    const releases = deps.releases || await (deps.fetchReleases || fetchReleases)({ fetchImpl, mirror });
    const wanted = input.build ? String(input.build) : '';
    const release = wanted
      ? (releases.find((item) => buildNumberOf(item.tag_name) === buildNumberOf(wanted)) || null)
      : pickLatestBuildRelease(releases);
    if (!release) {
      throw setupError('release_not_found', wanted
        ? L("GitHub Releases 中没有找到构建 {0}", [wanted])
        : L("GitHub Releases 中没有找到带 Windows 资产的 llama.cpp 构建"), {
        hint: L("检查网络能否访问 api.github.com；或指定 input.build（如 \"b13263\"）。"),
      });
    }
    const selectionEnv = requested === 'cpu'
      ? { ...env, gpu: null }
      : env;
    selection = (deps.selectAssets || selectReleaseAssets)(release, selectionEnv);
  } catch (error) {
    if (error?.code) throw error;
    throw setupError('network_error', L("查询 llama.cpp 最新版本失败：{0}", [String(error?.message ?? error)]), {
      hint: L("检查网络/代理（api.github.com）；在 GitHub 被阻断的网络里可设置环境变量 LLAMACPP_GH_MIRROR=https://gh-proxy.com 走镜像；稍后重试。"),
    });
  }
  if (!selection.ok) {
    throw setupError(selection.code || 'asset_not_found', selection.error, {
      available: selection.available, hint: selection.hint, tag: selection.tag,
    });
  }
  log(`release ${selection.tag}: variant=${selection.variant} assets=${selection.assets.map((a) => a.name).join(', ')}`);

  const totalBytes = selection.assets.reduce((sum, asset) => sum + (Number(asset.size) || 0), 0);
  const required = totalBytes * DISK_FACTOR + DISK_HEADROOM_BYTES;
  if (env.disk?.ok && Number.isFinite(env.disk.freeBytes) && env.disk.freeBytes < required) {
    throw setupError('disk_full', L("磁盘空间不足：需要约 {0} GiB，{1} 只剩 {2} GiB", [(required / GiB).toFixed(1), env.disk.path, (env.disk.freeBytes / GiB).toFixed(1)]), {
      requiredGiB: Math.round((required / GiB) * 10) / 10,
      freeGiB: env.disk.freeGiB,
      hint: L("清理 {0} 所在磁盘，或把部署目录改到更大的盘后重试。", [env.disk.path]),
    });
  }

  const staging = path.join(launcherRoot, `.setup-download-${Date.now().toString(36)}`);
  const downloads = [];
  const checkpoint = (value) => {
    if (signal?.aborted) throw abortError();
    progress(value);
  };
  try {
    fs.mkdirSync(staging, { recursive: true });
    for (let i = 0; i < selection.assets.length; i += 1) {
      const asset = selection.assets[i];
      const dest = path.join(staging, asset.name);
      checkpoint({ phase: 'download', pct: 12 + Math.round((i / selection.assets.length) * 55), detail: asset.name });
      log(`downloading ${asset.name} (${asset.size ?? '?'} bytes)`);
      const download = deps.download || downloadToFile;
      const received = await download(mirrorUrl(asset.url, mirror), dest, {
        fetchImpl,
        signal,
        onProgress: (got, total) => {
          const share = total ? Math.min(1, got / total) : 0;
          progress({
            phase: 'download',
            pct: 12 + Math.round(((i + share) / selection.assets.length) * 55),
            detail: `${asset.name}${total ? ` ${Math.round(share * 100)}%` : ''}`,
          });
        },
      });
      if (asset.size && received !== asset.size) {
        throw setupError('download_incomplete', L("{0} 大小不符：期望 {1}，实际 {2}", [asset.name, asset.size, received]), {
          hint: L("下载被截断（代理或网络中断）；重试即可。"),
        });
      }
      if (asset.digest && /^sha256:[a-f0-9]{64}$/i.test(asset.digest)) {
        const actual = sha256File(dest);
        const expected = asset.digest.slice('sha256:'.length).toLowerCase();
        if (actual !== expected) {
          throw setupError('checksum_mismatch', L("{0} 校验失败：期望 sha256 {1}，实际 {2}", [asset.name, expected, actual]), {
            hint: L("下载内容被篡改或不完整；重试下载。"),
          });
        }
      }
      downloads.push(dest);
    }

    checkpoint({ phase: 'extract', pct: 72, detail: `extracting ${downloads.length} archive(s)` });
    const extracted = path.join(staging, 'extracted');
    const extract = deps.extract || extractArchive;
    for (const zip of downloads) {
      await extract(zip, extracted, { run });
    }

    checkpoint({ phase: 'install', pct: 84, detail: launcherRoot });
    const serverExe = findServerExe(extracted);
    if (!serverExe) {
      throw setupError('extract_failed', L("压缩包里没有 llama-server.exe"), {
        hint: L("上游发行的资产结构可能已变化；请检查下载到的文件，或改用源码构建。"),
      });
    }
    const binaryDir = path.dirname(serverExe);
    const files = copyDirectory(binaryDir, launcherRoot);
    log(`installed ${files} files into ${launcherRoot}`);

    checkpoint({ phase: 'verify', pct: 90 });
    const verify = deps.verify || verifyServerBinary;
    const verified = await verify({ serverExe: path.join(launcherRoot, 'llama-server.exe'), run });
    log(`verified: ${verified.versionLine}`);
    checkpoint({ phase: 'done', pct: 99 });

    return {
      ok: true,
      build: selection.build,
      tag: selection.tag,
      variant: selection.variant,
      assets: selection.assets.map((asset) => asset.name),
      files,
      dir: launcherRoot,
      version: verified.versionLine,
      fingerprint: verified.fingerprint,
      warnings: selection.warnings || [],
    };
  } catch (error) {
    if (error?.name === 'AbortError' || signal?.aborted) {
      throw setupError('cancelled', L("安装已取消"));
    }
    throw error;
  } finally {
    try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}
