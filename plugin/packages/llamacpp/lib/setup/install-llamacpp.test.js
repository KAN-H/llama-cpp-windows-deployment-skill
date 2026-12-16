import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  downloadToFile, extractArchive, findServerExe, installLlamaCpp, sha256File, verifyServerBinary,
} from './install-llamacpp.js';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-install-'));
}

function fakeRelease(assets) {
  return { tag_name: 'b13263', prerelease: true, assets };
}

function assetOf(name, size, digest = null) {
  return { name, size, browser_download_url: `https://example.test/${name}`, digest };
}

const ENV_OK = {
  recommendation: { variant: 'cpu' },
  gpu: null,
  disk: { ok: true, path: 'C:/x', freeGiB: 40, freeBytes: 40 * 1024 ** 3 },
};

const CPU_ASSET = 'llama-b13263-bin-win-cpu-x64.zip';

function fakeDeps(options = {}) {
  const calls = { downloads: [], extracts: [], progress: [], logs: [] };
  const release = options.release || fakeRelease([assetOf(CPU_ASSET, 11)]);
  const deps = {
    env: options.env || ENV_OK,
    fetchReleases: options.fetchReleases || (async () => [release]),
    download: options.download || (async (url, dest, { onProgress }) => {
      calls.downloads.push(url);
      const bytes = 'x'.repeat(11);
      fs.writeFileSync(dest, bytes);
      if (onProgress) onProgress(6, 11);
      if (onProgress) onProgress(11, 11);
      return 11;
    }),
    extract: options.extract || (async (zip, dir) => {
      calls.extracts.push(zip);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'llama-server.exe'), 'MZ');
      fs.writeFileSync(path.join(dir, 'llama.dll'), 'dll');
    }),
    verify: options.verify || (async () => ({
      versionLine: 'version: 1.1.1-dev (build 13263, commit abc)',
      fingerprint: { modelsPreset: true, ctxSize: true, host: true, port: true, metrics: true },
    })),
    ...options.deps,
  };
  return { deps, calls, release };
}

function collectJob(root, overrides = {}) {
  const progress = [];
  return {
    progress,
    job: {
      launcherRoot: root,
      ports: { router: 8082 },
      input: {},
      progress: (value) => progress.push(value),
      log: () => {},
      ...overrides,
    },
  };
}

test('the happy path installs files, verifies the binary and cleans staging', async () => {
  const root = tempDir();
  try {
    const { deps, calls } = fakeDeps();
    const { job, progress } = collectJob(root);
    const result = await installLlamaCpp(job, deps);
    assert.equal(result.ok, true);
    assert.equal(result.build, 'b13263');
    assert.equal(result.variant, 'cpu-x64');
    assert.equal(result.files, 2);
    assert.equal(result.version, 'version: 1.1.1-dev (build 13263, commit abc)');
    assert.ok(fs.existsSync(path.join(root, 'llama-server.exe')));
    assert.ok(fs.existsSync(path.join(root, 'llama.dll')));
    assert.deepEqual(fs.readdirSync(root).filter((name) => name.startsWith('.setup-download-')), []);
    assert.deepEqual(calls.downloads, ['https://example.test/llama-b13263-bin-win-cpu-x64.zip']);
    assert.equal(calls.extracts.length, 1);
    const pcts = progress.map((item) => item.pct);
    assert.deepEqual(pcts, [...pcts].sort((a, b) => a - b), 'progress must never rewind');
    assert.ok(progress.some((item) => item.phase === 'download'));
    assert.ok(progress.some((item) => item.phase === 'verify'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a configured mirror rewrites both the release lookup and the asset download', async () => {
  const root = tempDir();
  try {
    const seenReleases = [];
    const downloads = [];
    const release = fakeRelease([assetOf(CPU_ASSET, 11)]);
    const { deps } = fakeDeps({
      fetchReleases: async (options) => {
        seenReleases.push(options.mirror);
        return [release];
      },
      download: async (url, dest) => {
        downloads.push(url);
        fs.writeFileSync(dest, 'x'.repeat(11));
        return 11;
      },
    });
    deps.mirror = 'https://gh-proxy.com/';
    const { job } = collectJob(root);
    const result = await installLlamaCpp(job, deps);
    assert.equal(result.ok, true);
    assert.deepEqual(seenReleases, ['https://gh-proxy.com/']);
    assert.deepEqual(downloads, [`https://gh-proxy.com/https://example.test/${CPU_ASSET}`]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('an offline release lookup surfaces as network_error with a hint', async () => {
  const root = tempDir();
  try {
    const offline = new Error('getaddrinfo ENOTFOUND api.github.com');
    offline.code = 'network_error';
    const { deps } = fakeDeps({ fetchReleases: async () => { throw offline; } });
    const { job } = collectJob(root);
    await assert.rejects(installLlamaCpp(job, deps), (error) => {
      assert.equal(error.code, 'network_error');
      assert.match(error.message, /ENOTFOUND/);
      return true;
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('insufficient disk fails before any download starts', async () => {
  const root = tempDir();
  try {
    const small = { ...ENV_OK, disk: { ok: true, path: 'D:/small', freeGiB: 1, freeBytes: 1024 ** 3 } };
    let downloaded = false;
    const bigRelease = fakeRelease([assetOf(CPU_ASSET, 400 * 1024 * 1024)]);
    const { deps } = fakeDeps({ env: small, release: bigRelease, download: async () => { downloaded = true; return 11; } });
    const { job } = collectJob(root);
    await assert.rejects(installLlamaCpp(job, deps), (error) => {
      assert.equal(error.code, 'disk_full');
      assert.match(error.message, /D:\/small/);
      assert.match(error.hint, /清理/);
      return true;
    });
    assert.equal(downloaded, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a renamed upstream asset fails with asset_not_found and lists what exists', async () => {
  const root = tempDir();
  try {
    const renamed = fakeRelease([assetOf('llama-b13263-windows-cpu.zip', 11)]);
    const { deps } = fakeDeps({ release: renamed });
    const { job } = collectJob(root, { input: { build: 'b13263' } });
    await assert.rejects(installLlamaCpp(job, deps), (error) => {
      assert.equal(error.code, 'asset_not_found');
      assert.ok(error.available.includes('llama-b13263-windows-cpu.zip'));
      assert.match(error.hint, /llama-b13263-windows-cpu\.zip/);
      return true;
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a truncated download is rejected by size check', async () => {
  const root = tempDir();
  try {
    const { deps } = fakeDeps({ download: async (url, dest) => { fs.writeFileSync(dest, 'short'); return 5; } });
    const { job } = collectJob(root);
    await assert.rejects(installLlamaCpp(job, deps), (error) => error.code === 'download_incomplete' && /期望 11/.test(error.message));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a digest mismatch is rejected before extraction', async () => {
  const root = tempDir();
  try {
    const release = fakeRelease([assetOf(CPU_ASSET, 11, `sha256:${'0'.repeat(64)}`)]);
    let extracted = false;
    const { deps } = fakeDeps({
      release,
      extract: async () => { extracted = true; },
    });
    const { job } = collectJob(root);
    await assert.rejects(installLlamaCpp(job, deps), (error) => error.code === 'checksum_mismatch');
    assert.equal(extracted, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a matching sha256 digest is accepted', async () => {
  const root = tempDir();
  try {
    const content = 'x'.repeat(11);
    const digest = `sha256:${crypto.createHash('sha256').update(content).digest('hex')}`;
    const release = fakeRelease([assetOf(CPU_ASSET, 11, digest)]);
    const { deps } = fakeDeps({ release });
    const { job } = collectJob(root);
    const result = await installLlamaCpp(job, deps);
    assert.equal(result.ok, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('missing MSVC runtime (0xC0000135) becomes runtime_missing with the redist link', async () => {
  const run = async (exe, args) => (args[0] === '--version'
    ? { status: -1073741515, stdout: '', stderr: '' }
    : { status: 0, stdout: '', stderr: '' });
  await assert.rejects(
    verifyServerBinary({ serverExe: 'C:\\fake\\llama-server.exe', run }),
    (error) => {
      assert.equal(error.code, 'runtime_missing');
      assert.match(error.hint, /vc_redist\.x64\.exe/);
      return true;
    },
  );
});

test('verifyServerBinary fingerprints --help and rejects a binary without router flags', async () => {
  const okRun = async (exe, args) => (args[0] === '--version'
    ? { status: 0, stdout: 'version: 1.1.1-dev (build 13263)\n', stderr: '' }
    : { status: 0, stdout: '--models-preset --ctx-size --host --port --metrics', stderr: '' });
  const ok = await verifyServerBinary({ serverExe: 'llama-server.exe', run: okRun });
  assert.equal(ok.fingerprint.modelsPreset, true);
  assert.match(ok.versionLine, /build 13263/);

  const oldRun = async (exe, args) => (args[0] === '--version'
    ? { status: 0, stdout: 'version: old', stderr: '' }
    : { status: 0, stdout: '--host --port', stderr: '' });
  await assert.rejects(verifyServerBinary({ serverExe: 'llama-server.exe', run: oldRun }), (error) => error.code === 'fingerprint_mismatch');
});

test('verifyServerBinary reports a generic non-zero exit as verify_failed', async () => {
  const run = async () => ({ status: 1, stdout: '', stderr: 'boom' });
  await assert.rejects(verifyServerBinary({ serverExe: 'x', run }), (error) => error.code === 'verify_failed' && /boom/.test(error.message));
});

test('a pre-aborted signal never starts detection or download', async () => {
  const root = tempDir();
  try {
    let detected = false;
    const controller = new AbortController();
    controller.abort();
    const { deps } = fakeDeps({ deps: { detect: async () => { detected = true; return ENV_OK; } } });
    const { job } = collectJob(root, { signal: controller.signal });
    await assert.rejects(installLlamaCpp(job, deps), (error) => error.code === 'cancelled');
    assert.equal(detected, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('finding llama-server.exe works at the root and inside one nested folder', () => {
  const root = tempDir();
  try {
    fs.writeFileSync(path.join(root, 'llama-server.exe'), '');
    assert.equal(findServerExe(root), path.join(root, 'llama-server.exe'));

    const nestedRoot = tempDir();
    try {
      const nested = path.join(nestedRoot, 'build', 'bin', 'Release');
      fs.mkdirSync(nested, { recursive: true });
      fs.writeFileSync(path.join(nested, 'llama-server.exe'), '');
      assert.equal(findServerExe(nestedRoot), path.join(nested, 'llama-server.exe'));
      assert.equal(findServerExe(path.join(nestedRoot, 'missing')), null);
    } finally {
      fs.rmSync(nestedRoot, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('downloadToFile streams bytes, reports progress and deletes partial files on error', async () => {
  const root = tempDir();
  try {
    const dest = path.join(root, 'a.zip');
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('hello '));
        controller.enqueue(new TextEncoder().encode('world'));
        controller.close();
      },
    });
    const seen = [];
    const received = await downloadToFile('https://example.test/a.zip', dest, {
      fetchImpl: async () => new Response(body, { status: 200, headers: { 'content-length': '11' } }),
      onProgress: (got, total) => seen.push([got, total]),
    });
    assert.equal(received, 11);
    assert.equal(fs.readFileSync(dest, 'utf8'), 'hello world');
    assert.deepEqual(seen.at(-1), [11, 11]);

    const failing = async () => { throw new Error('connect ECONNREFUSED'); };
    await assert.rejects(downloadToFile('https://example.test/b.zip', path.join(root, 'b.zip'), { fetchImpl: failing }),
      (error) => error.code === 'network_error' && /ECONNREFUSED/.test(error.message));
    assert.equal(fs.existsSync(path.join(root, 'b.zip')), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('downloadToFile rejects a write failure instead of crashing the process', async () => {
    const root = tempDir();
    try {
      const blocked = path.join(root, 'dest-is-a-directory');
      fs.mkdirSync(blocked);
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('x'));
          controller.close();
        },
      });
      await assert.rejects(
        downloadToFile('https://example.test/a.zip', blocked, {
          fetchImpl: async () => new Response(body, { status: 200 }),
        }),
        (error) => Boolean(error.code),
      );
      assert.equal(fs.statSync(blocked).isDirectory(), true, 'the existing directory is left alone');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
});

test('extractArchive reports tar failures as extract_failed', async () => {
  const root = tempDir();
  try {
    await assert.rejects(
      extractArchive(path.join(root, 'broken.zip'), path.join(root, 'out'), {
        run: async () => ({ status: 2, stdout: '', stderr: 'tar: Error opening archive' }),
      }),
      (error) => error.code === 'extract_failed' && /tar: Error opening archive/.test(error.message),
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
