/**
 * Upstream llama.cpp release lookup and asset selection (T11).
 *
 * The release page is a moving target. Two traps seen on a real clean machine
 * (2026-12-14):
 *   - `releases/latest` returned v1.1.1 whose only asset is `nightly-tag.txt`;
 *     the Windows binaries live in rolling `b<build>` pre-releases. So we list
 *     releases and take the newest `b<number>` that actually ships Windows
 *     assets, instead of trusting `/latest`.
 *   - asset names change over time (`cuda-13.3` became `cuda-13.5`). When the
 *     expected name is absent we return every name that *is* there, so the
 *     error is actionable instead of a 404.
 *
 * Pure selection logic: network access is injected (`fetchImpl`) and the API
 * shape is the one GitHub actually returns.
 */
import { L } from '../msg.js';

export const RELEASES_API = 'https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=50';
export const RELEASES_PAGE = 'https://github.com/ggml-org/llama.cpp/releases';

const LLAMA_ZIP_RE = /^llama-b(\d+)-bin-win-(cpu|cuda-(\d+)\.(\d+))-(x64|arm64)\.zip$/i;
const CUDART_ZIP_RE = /^cudart-llama-bin-win-cuda-(\d+)\.(\d+)-(x64|arm64)\.zip$/i;

/** @param {unknown} tag */
export function buildNumberOf(tag) {
  const match = /^b(\d+)$/.exec(String(tag ?? '').trim());
  return match ? Number(match[1]) : null;
}

/**
 * Prefix a GitHub URL with a mirror (e.g. `https://gh-proxy.com`), used when
 * releases/downloads are blocked on the user's network (`LLAMACPP_GH_MIRROR`).
 * @param {string} url
 * @param {string} [mirror]
 */
export function mirrorUrl(url, mirror) {
  const base = String(mirror || '').trim().replace(/\/+$/, '');
  if (!base) return url;
  return `${base}/${url}`;
}

/**
 * @param {{ fetchImpl?: Function, timeoutMs?: number, url?: string, mirror?: string }} [options]
 * @returns {Promise<object[]>} GitHub releases array
 */
export async function fetchReleases({ fetchImpl = fetch, timeoutMs = 20000, url = RELEASES_API, mirror = process.env.LLAMACPP_GH_MIRROR } = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('fetch is unavailable');
  const target = mirrorUrl(url, mirror);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1000, timeoutMs));
  let response;
  try {
    response = await fetchImpl(target, {
      headers: {
        accept: 'application/vnd.github+json',
        'user-agent': 'kan-h-dsh-llamacpp-setup',
      },
      signal: controller.signal,
    });
  } catch (error) {
    const wrapped = new Error(L("无法访问 GitHub Releases API：{0}", [String(error?.message ?? error)]));
    wrapped.code = 'network_error';
    throw wrapped;
  } finally {
    clearTimeout(timer);
  }
  if (!response || response.ok !== true) {
    const error = new Error(L("GitHub Releases API 返回 HTTP {0}", [response?.status ?? '?']));
    error.code = 'network_error';
    throw error;
  }
  const body = await response.json();
  if (!Array.isArray(body)) throw new Error(L("GitHub Releases API 返回的不是数组"));
  return body;
}

/** @param {object} release */
export function parseReleaseAssets(release) {
  const cpu = [];
  const cuda = [];
  const cudart = [];
  const others = [];
  for (const asset of Array.isArray(release?.assets) ? release.assets : []) {
    const name = String(asset?.name ?? '');
    const record = {
      name,
      size: Number.isFinite(Number(asset?.size)) ? Number(asset.size) : null,
      url: asset?.browser_download_url || asset?.url || null,
      digest: typeof asset?.digest === 'string' ? asset.digest : null,
    };
    let match = LLAMA_ZIP_RE.exec(name);
    if (match) {
      const entry = {
        ...record,
        build: Number(match[1]),
        arch: match[5].toLowerCase(),
      };
      if (/^cpu$/i.test(match[2])) {
        cpu.push(entry);
      } else {
        cuda.push({ ...entry, cuda: `${match[3]}.${match[4]}` });
      }
      continue;
    }
    match = CUDART_ZIP_RE.exec(name);
    if (match) {
      cudart.push({ ...record, cuda: `${match[1]}.${match[2]}`, arch: match[3].toLowerCase() });
      continue;
    }
    others.push(name);
  }
  return { cpu, cuda, cudart, others };
}

/**
 * Newest rolling build that ships at least one Windows llama zip.
 * @param {object[]} releases
 * @returns {object|null}
 */
export function pickLatestBuildRelease(releases) {
  const candidates = [];
  for (const release of Array.isArray(releases) ? releases : []) {
    const build = buildNumberOf(release?.tag_name);
    if (build === null) continue;
    const parsed = parseReleaseAssets(release);
    if (parsed.cpu.length + parsed.cuda.length === 0) continue;
    candidates.push({ release, build });
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => b.build - a.build);
  return candidates[0].release;
}

function versionParts(text) {
  return String(text || '').split('.').map((part) => Number(part) || 0);
}

function compareVersions(a, b) {
  const pa = versionParts(a);
  const pb = versionParts(b);
  return (pa[0] - pb[0]) || (pa[1] - pb[1]);
}

function archOf(env) {
  return env?.arch === 'arm64' ? 'arm64' : 'x64';
}

function assetNotFound(release, env, detail) {
  const parsed = parseReleaseAssets(release);
  const available = [
    ...parsed.cpu.map((a) => a.name),
    ...parsed.cuda.map((a) => a.name),
    ...parsed.cudart.map((a) => a.name),
    ...parsed.others,
  ];
  return {
    ok: false,
    code: 'asset_not_found',
    error: L("没有找到可用的 llama.cpp Windows 构建资产：{0}", [detail]),
    tag: release?.tag_name || null,
    available,
    hint: L("上游资产命名可能已变化。请查看 {0}{1} 的 Assets；", [RELEASES_PAGE, release?.tag_name ? `/tag/${release.tag_name}` : ''])
      + L("当前 release 的资产：{0}", [available.join(', ') || L("(无)")]),
  };
}

/**
 * Pick the asset(s) for this machine.
 * @param {object} release a release returned by the API
 * @param {{ gpu?: object|null, arch?: string }} [env]
 */
export function selectReleaseAssets(release, env = {}) {
  const build = buildNumberOf(release?.tag_name);
  const parsed = parseReleaseAssets(release);
  const arch = archOf(env);
  if (build === null) {
    return {
      ok: false, code: 'release_invalid',
      error: L("不是有效的 llama.cpp 构建 tag：{0}", [release?.tag_name ?? L("(空)")]),
      hint: L("期望形如 b13263 的 tag，见 {0}", [RELEASES_PAGE]),
    };
  }

  if (env?.gpu && env.gpu.vendor === 'nvidia') {
    const computeMajor = Number(String(env.gpu.computeCap || '0').split('.')[0]) || 0;
    // Blackwell (sm_120) dropped out of CUDA 12.x builds; see skill baseline.
    const minCudaMajor = computeMajor >= 12 ? 13 : 12;
    const candidates = parsed.cuda
      .filter((asset) => asset.arch === arch)
      .filter((asset) => Number(versionParts(asset.cuda)[0]) >= minCudaMajor)
      .sort((a, b) => compareVersions(b.cuda, a.cuda));
    if (!candidates.length) {
      const allCuda = parsed.cuda.map((a) => `${a.name}(cuda ${a.cuda}, ${a.arch})`);
      const detail = computeMajor >= 12
        ? L("RTX Blackwell（compute {0}）需要 CUDA {1}+ 的 x64 构建", [env.gpu.computeCap, minCudaMajor])
        : L("没有适配 {0} 的 CUDA 构建", [env.gpu.name || 'NVIDIA GPU']);
      const miss = assetNotFound(release, env, detail);
      return { ...miss, hint: L("{0}；已找到的 CUDA 资产：{1}", [miss.hint, allCuda.join(', ') || L("(无)")]) };
    }
    const main = candidates[0];
    const cudart = parsed.cudart
      .filter((asset) => asset.arch === arch && asset.cuda === main.cuda)
      .sort((a, b) => compareVersions(b.cuda, a.cuda))[0] || null;
    const warnings = [];
    if (!cudart) {
      warnings.push({
        code: 'cudart_missing',
        message: L("未找到与 cuda {0} 匹配的 cudart 运行时包；若系统没有 CUDA 运行库，llama-server.exe 将报缺 cudart64_*.dll", [main.cuda]),
      });
    }
    return {
      ok: true,
      build: `b${build}`,
      tag: release.tag_name,
      variant: `cuda-${main.cuda}`,
      assets: cudart ? [main, cudart] : [main],
      warnings,
    };
  }

  const cpu = parsed.cpu
    .filter((asset) => asset.arch === arch)
    .sort((a, b) => b.build - a.build)[0]
    || parsed.cpu.find((asset) => asset.arch === 'x64');
  if (!cpu) {
    return assetNotFound(release, env, L("未找到 win-cpu-{0} 构建", [arch]));
  }
  return {
    ok: true,
    build: `b${build}`,
    tag: release.tag_name,
    variant: `cpu-${cpu.arch}`,
    assets: [cpu],
    warnings: [],
  };
}
