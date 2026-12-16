import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildNumberOf, fetchReleases, mirrorUrl, parseReleaseAssets, pickLatestBuildRelease, selectReleaseAssets,
} from './release.js';

const asset = (name, size = 1000) => ({
  name,
  size,
  browser_download_url: `https://github.com/ggml-org/llama.cpp/releases/download/x/${name}`,
  digest: `sha256:${'a'.repeat(64)}`,
});

function release(tag, names, extra = {}) {
  return { tag_name: tag, prerelease: true, assets: names.map((name) => asset(name)), ...extra };
}

const CUDA_ASSETS = [
  'cudart-llama-bin-win-cuda-12.4-x64.zip',
  'cudart-llama-bin-win-cuda-13.5-x64.zip',
  'llama-b13263-bin-win-cpu-arm64.zip',
  'llama-b13263-bin-win-cpu-x64.zip',
  'llama-b13263-bin-win-cuda-12.4-x64.zip',
  'llama-b13263-bin-win-cuda-13.5-arm64.zip',
  'llama-b13263-bin-win-cuda-13.5-x64.zip',
];

test('mirrorUrl prefixes GitHub URLs only when a mirror is configured', () => {
  const url = 'https://api.github.com/x';
  assert.equal(mirrorUrl(url, ''), url);
  assert.equal(mirrorUrl(url, '  '), url);
  assert.equal(mirrorUrl(url, 'https://gh-proxy.com/'), 'https://gh-proxy.com/https://api.github.com/x');
  assert.equal(mirrorUrl(url, 'https://gh-proxy.com'), 'https://gh-proxy.com/https://api.github.com/x');
});

test('fetchReleases requests the mirrored API URL when mirror is set', async () => {
  const seen = [];
  const result = await fetchReleases({
    mirror: 'https://mirror.example/',
    fetchImpl: async (url) => {
      seen.push(url);
      return { ok: true, json: async () => [{ tag_name: 'b1', assets: [] }] };
    },
  });
  assert.equal(result.length, 1);
  assert.equal(seen[0], 'https://mirror.example/https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=50');
});

test('build numbers parse only from b-prefixed tags', () => {
  assert.equal(buildNumberOf('b13263'), 13263);
  assert.equal(buildNumberOf('v1.1.1'), null);
  assert.equal(buildNumberOf('b1732'), 1732);
  assert.equal(buildNumberOf(''), null);
});

test('the newest rolling build wins, not releases/latest (which ships no binaries)', () => {
  const releases = [
    release('v1.1.1', ['nightly-tag.txt']),
    release('b13171', ['llama-b13171-bin-win-cpu-x64.zip']),
    release('b13263', CUDA_ASSETS),
    release('b13200', ['llama-b13200-bin-win-cpu-x64.zip']),
  ];
  const picked = pickLatestBuildRelease(releases);
  assert.equal(picked.tag_name, 'b13263');

  assert.equal(pickLatestBuildRelease([release('v1.1.1', ['nightly-tag.txt'])]), null);
  assert.equal(pickLatestBuildRelease([]), null);
});

test('a machine without an NVIDIA GPU gets the CPU x64 build', () => {
  const picked = pickLatestBuildRelease([release('b13263', CUDA_ASSETS)]);
  const selection = selectReleaseAssets(picked, { gpu: null, arch: 'x64' });
  assert.equal(selection.ok, true);
  assert.equal(selection.variant, 'cpu-x64');
  assert.equal(selection.build, 'b13263');
  assert.deepEqual(selection.assets.map((a) => a.name), ['llama-b13263-bin-win-cpu-x64.zip']);
  assert.equal(selection.assets[0].size, 1000);
  assert.match(selection.assets[0].digest, /^sha256:/);
});

test('an arm64 machine selects the arm64 CPU asset', () => {
  const picked = pickLatestBuildRelease([release('b13263', CUDA_ASSETS)]);
  const selection = selectReleaseAssets(picked, { gpu: null, arch: 'arm64' });
  assert.equal(selection.variant, 'cpu-arm64');
  assert.equal(selection.assets[0].name, 'llama-b13263-bin-win-cpu-arm64.zip');
});

test('an RTX 5060 Ti (compute 12.0) gets the newest CUDA 13.x build plus its cudart', () => {
  const picked = pickLatestBuildRelease([release('b13263', CUDA_ASSETS)]);
  const selection = selectReleaseAssets(picked, {
    gpu: { vendor: 'nvidia', name: 'NVIDIA GeForce RTX 5060 Ti', computeCap: '12.0' },
    arch: 'x64',
  });
  assert.equal(selection.ok, true);
  assert.equal(selection.variant, 'cuda-13.5');
  assert.deepEqual(selection.assets.map((a) => a.name), [
    'llama-b13263-bin-win-cuda-13.5-x64.zip',
    'cudart-llama-bin-win-cuda-13.5-x64.zip',
  ]);
  assert.deepEqual(selection.warnings, []);
});

test('an older GPU may still use a CUDA 12 build when no 13.x exists', () => {
  const picked = pickLatestBuildRelease([release('b13263', [
    'llama-b13263-bin-win-cuda-12.4-x64.zip',
    'cudart-llama-bin-win-cuda-12.4-x64.zip',
  ])]);
  const selection = selectReleaseAssets(picked, {
    gpu: { vendor: 'nvidia', name: 'RTX 3090', computeCap: '8.6' }, arch: 'x64',
  });
  assert.equal(selection.ok, true);
  assert.equal(selection.variant, 'cuda-12.4');
});

test('a Blackwell GPU with only CUDA 12 assets fails with the available list', () => {
  const picked = pickLatestBuildRelease([release('b13263', [
    'llama-b13263-bin-win-cuda-12.4-x64.zip',
    'llama-b13263-bin-win-cpu-x64.zip',
  ])]);
  const selection = selectReleaseAssets(picked, {
    gpu: { vendor: 'nvidia', name: 'NVIDIA GeForce RTX 5060 Ti', computeCap: '12.0' }, arch: 'x64',
  });
  assert.equal(selection.ok, false);
  assert.equal(selection.code, 'asset_not_found');
  assert.match(selection.error, /CUDA 13\+/);
  assert.ok(selection.available.includes('llama-b13263-bin-win-cuda-12.4-x64.zip'));
  assert.match(selection.hint, /releases/);
});

test('a renamed upstream asset yields asset_not_found listing what exists', () => {
  const renamed = release('b13263', ['llama-b13263-windows-cpu.zip', 'llama-b13263-bin-win-cuda-13.5-x64.zip']);
  const selection = selectReleaseAssets(renamed, { gpu: null, arch: 'x64' });
  assert.equal(selection.ok, false);
  assert.equal(selection.code, 'asset_not_found');
  assert.deepEqual(selection.available, [
    'llama-b13263-bin-win-cuda-13.5-x64.zip',
    'llama-b13263-windows-cpu.zip',
  ]);
  assert.match(selection.hint, /llama-b13263-windows-cpu\.zip/);
});

test('a CUDA build without a matching cudart warns instead of silently omitting it', () => {
  const picked = pickLatestBuildRelease([release('b13263', ['llama-b13263-bin-win-cuda-13.5-x64.zip'])]);
  const selection = selectReleaseAssets(picked, {
    gpu: { vendor: 'nvidia', name: 'RTX 5060 Ti', computeCap: '12.0' }, arch: 'x64',
  });
  assert.equal(selection.ok, true);
  assert.equal(selection.warnings[0].code, 'cudart_missing');
});

test('asset parsing keeps non-matching names for diagnostics', () => {
  const parsed = parseReleaseAssets(release('b13263', ['llama-b13263-bin-win-cpu-x64.zip', 'nightly-tag.txt']));
  assert.equal(parsed.cpu.length, 1);
  assert.deepEqual(parsed.others, ['nightly-tag.txt']);
});

test('fetchReleases turns HTTP and network failures into network_error', async () => {
  await assert.rejects(
    fetchReleases({ fetchImpl: async () => ({ ok: false, status: 503, json: async () => [] }) }),
    (error) => error.code === 'network_error' && /503/.test(error.message),
  );
  await assert.rejects(
    fetchReleases({ fetchImpl: async () => { throw new Error('connect ECONNREFUSED'); } }),
    (error) => error.code === 'network_error' && /ECONNREFUSED/.test(error.message),
  );
  await assert.rejects(
    fetchReleases({ fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ message: 'not array' }) }) }),
    /不是数组/,
  );
});

test('fetchReleases sends a user agent and returns the parsed array', async () => {
  let seen;
  const body = [release('b13263', CUDA_ASSETS)];
  const result = await fetchReleases({
    fetchImpl: async (url, init) => {
      seen = { url, init };
      return { ok: true, status: 200, json: async () => body };
    },
  });
  assert.equal(result.length, 1);
  assert.match(seen.url, /api\.github\.com\/repos\/ggml-org\/llama\.cpp\/releases/);
  assert.match(seen.init.headers['user-agent'], /llamacpp/);
});
