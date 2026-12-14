import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildLlamaCpp, importExistingServer, runBuildCommand } from './build.js';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-build-'));
}

function setupFixture() {
  const root = tempDir();
  const sourceDir = path.join(root, 'src');
  fs.mkdirSync(sourceDir, { recursive: true });
  fs.writeFileSync(path.join(sourceDir, 'CMakeLists.txt'), 'cmake_minimum_required(VERSION 3.14)\n');
  const launcherRoot = path.join(root, 'deploy');
  const buildDir = path.join(root, 'build');
  return { root, sourceDir, launcherRoot, buildDir };
}

const OK_TOOLCHAIN = {
  ok: true,
  vs: { found: true, installPath: 'C:/VS', vcvars64: 'C:/VS/VC/Auxiliary/Build/vcvars64.bat' },
  cmake: { found: true, path: 'cmake', version: '4.1.0' },
  ninja: { found: true, path: 'ninja', version: '1.13.1' },
  cuda: { found: true, path: 'nvcc', version: '13.3' },
  missing: [], hints: [],
};

const OK_VERIFY = async () => ({
  versionLine: 'version: 1.1.1-dev (build 13263, commit abc)',
  fingerprint: { modelsPreset: true, ctxSize: true, host: true, port: true, metrics: true },
});

test('a CUDA source build runs vcvars64+cmake in one cmd line and installs the server', async () => {
  const f = setupFixture();
  try {
    const progress = [];
    const logs = [];
    let seen;
    const deps = {
      detectToolchain: async ({ variant }) => { assert.equal(variant, 'cuda'); return OK_TOOLCHAIN; },
      runBuild: async (command, args, options) => {
        seen = { command, args };
        options.onLine('-- Configuring done');
        fs.mkdirSync(path.join(f.buildDir, 'bin'), { recursive: true });
        fs.writeFileSync(path.join(f.buildDir, 'bin', 'llama-server.exe'), 'MZ');
        fs.writeFileSync(path.join(f.buildDir, 'bin', 'ggml-cuda.dll'), 'dll');
        return { status: 0, stdout: '', stderr: '', aborted: false };
      },
      verify: OK_VERIFY,
    };
    const result = await buildLlamaCpp({
      launcherRoot: f.launcherRoot,
      input: { sourceDir: f.sourceDir, buildDir: f.buildDir, variant: 'cuda', arch: '12.0', jobs: 4 },
      progress: (value) => progress.push(value),
      log: (line) => logs.push(line),
    }, deps);
    assert.equal(result.ok, true);
    assert.equal(result.source, 'build');
    assert.equal(result.variant, 'cuda');
    assert.equal(result.files, 2);
    assert.ok(fs.existsSync(path.join(f.launcherRoot, 'llama-server.exe')));
    assert.equal(seen.command, 'cmd.exe');
    assert.deepEqual(seen.args.slice(0, 3), ['/d', '/s', '/c']);
    assert.match(seen.args[3], /^call ".*vcvars64\.bat" >nul && cmake /);
    assert.match(seen.args[3], /-DGGML_CUDA=ON -DCMAKE_CUDA_ARCHITECTURES=120/);
    assert.match(seen.args[3], /--target llama-server -j 4/);
    assert.ok(logs.some((line) => line.includes('-- Configuring done')));
    assert.ok(progress.some((item) => item.phase === 'configure+build'));
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('a missing toolchain fails with toolchain_missing and the install hints', async () => {
  const f = setupFixture();
  try {
    await assert.rejects(buildLlamaCpp({
      launcherRoot: f.launcherRoot,
      input: { sourceDir: f.sourceDir, buildDir: f.buildDir, variant: 'cpu' },
    }, {
      detectToolchain: async () => ({
        ok: false, missing: ['vs', 'cmake'], hints: ['install VS Build Tools', 'install CMake'], vs: {}, cmake: {}, ninja: {},
      }),
      runBuild: async () => { throw new Error('must not build'); },
    }), (error) => {
      assert.equal(error.code, 'toolchain_missing');
      assert.deepEqual(error.missing, ['vs', 'cmake']);
      assert.match(error.hint, /install VS Build Tools/);
      return true;
    });
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('a missing source tree fails with source_missing before touching the toolchain', async () => {
  const f = setupFixture();
  try {
    let detected = false;
    await assert.rejects(buildLlamaCpp({
      launcherRoot: f.launcherRoot,
      input: { sourceDir: path.join(f.root, 'nope'), variant: 'cpu' },
    }, { detectToolchain: async () => { detected = true; return OK_TOOLCHAIN; } }), (error) => error.code === 'source_missing');
    assert.equal(detected, false);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('a non-zero cmake exit becomes build_failed with the log tail', async () => {
  const f = setupFixture();
  try {
    await assert.rejects(buildLlamaCpp({
      launcherRoot: f.launcherRoot,
      input: { sourceDir: f.sourceDir, buildDir: f.buildDir, variant: 'cpu' },
    }, {
      detectToolchain: async () => OK_TOOLCHAIN,
      runBuild: async () => ({ status: 1, stdout: 'line a\nline b', stderr: 'fatal error C1083', aborted: false }),
    }), (error) => {
      assert.equal(error.code, 'build_failed');
      assert.match(error.message, /exit 1/);
      assert.match(error.tail, /fatal error C1083/);
      return true;
    });
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('an aborted build reports cancelled and never copies output', async () => {
  const f = setupFixture();
  try {
    const controller = new AbortController();
    const pending = buildLlamaCpp({
      launcherRoot: f.launcherRoot,
      input: { sourceDir: f.sourceDir, buildDir: f.buildDir, variant: 'cpu' },
      signal: controller.signal,
    }, {
      detectToolchain: async () => OK_TOOLCHAIN,
      runBuild: async () => {
        controller.abort();
        return { status: null, stdout: '', stderr: '', aborted: true };
      },
    });
    await assert.rejects(pending, (error) => error.code === 'cancelled');
    assert.equal(fs.existsSync(path.join(f.launcherRoot, 'llama-server.exe')), false);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('a build that produced no llama-server.exe is reported as build_output_missing', async () => {
  const f = setupFixture();
  try {
    await assert.rejects(buildLlamaCpp({
      launcherRoot: f.launcherRoot,
      input: { sourceDir: f.sourceDir, buildDir: f.buildDir, variant: 'cpu' },
    }, {
      detectToolchain: async () => OK_TOOLCHAIN,
      runBuild: async () => ({ status: 0, stdout: '', stderr: '', aborted: false }),
    }), (error) => error.code === 'build_output_missing');
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('runBuildCommand streams output and kills the process tree when aborted', async () => {
  const script = "console.log('hello-from-child'); console.error('warn-child'); setTimeout(() => {}, 30000);";
  const lines = [];
  const ok = await runBuildCommand(process.execPath, ['-e', "console.log('ok-line');"], {
    onLine: (line) => lines.push(line),
  });
  assert.equal(ok.status, 0);
  assert.ok(lines.some((line) => line.includes('ok-line')));

  const controller = new AbortController();
  const started = Date.now();
  const running = runBuildCommand(process.execPath, ['-e', script], {
    signal: controller.signal,
    onLine: (line) => lines.push(line),
  });
  await new Promise((resolve) => setTimeout(resolve, 250));
  controller.abort();
  const result = await running;
  assert.equal(result.aborted, true);
  assert.ok(Date.now() - started < 15000, 'abort must not wait for the child to exit on its own');
  assert.ok(lines.some((line) => line.includes('hello-from-child')));
});

test('runBuildCommand passes a cmd.exe /c line verbatim so quoted paths with spaces work', { skip: process.platform !== 'win32' }, async () => {
  const root = tempDir();
  try {
    const batDir = path.join(root, 'proof dir with spaces');
    fs.mkdirSync(batDir, { recursive: true });
    const bat = path.join(batDir, 'probe bat.cmd');
    fs.writeFileSync(bat, '@echo off\r\necho PROBE_OK\r\n', 'utf8');
    const lines = [];
    const result = await runBuildCommand('cmd.exe', ['/d', '/s', '/c', `call "${bat}" >nul && echo DONE_AFTER_CALL`], {
      onLine: (line) => lines.push(line),
    });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(lines.some((line) => line.includes('DONE_AFTER_CALL')), 'the command after the quoted call never ran');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('importExistingServer copies the exe and sibling DLLs into the deployment root', async () => {
  const root = tempDir();
  try {
    const fromDir = path.join(root, 'hand-built');
    fs.mkdirSync(fromDir, { recursive: true });
    fs.writeFileSync(path.join(fromDir, 'llama-server.exe'), 'MZ');
    fs.writeFileSync(path.join(fromDir, 'llama.dll'), 'dll');
    fs.writeFileSync(path.join(fromDir, 'ggml-cuda.dll'), 'cuda');
    const launcherRoot = path.join(root, 'deploy');
    const result = await importExistingServer({ from: fromDir, launcherRoot }, { verify: OK_VERIFY });
    assert.equal(result.ok, true);
    assert.equal(result.files, 3);
    assert.equal(fs.readFileSync(path.join(launcherRoot, 'llama-server.exe'), 'utf8'), 'MZ');
    assert.ok(fs.existsSync(path.join(launcherRoot, 'ggml-cuda.dll')));
    assert.equal(result.version, 'version: 1.1.1-dev (build 13263, commit abc)');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('importExistingServer rejects a missing or misnamed source', async () => {
  const root = tempDir();
  try {
    await assert.rejects(importExistingServer({ from: path.join(root, 'nope'), launcherRoot: path.join(root, 'd') }),
      (error) => error.code === 'import_missing');
    const wrong = path.join(root, 'llama-cli.exe');
    fs.writeFileSync(wrong, 'x');
    await assert.rejects(importExistingServer({ from: wrong, launcherRoot: path.join(root, 'd') }),
      (error) => error.code === 'import_missing');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('buildLlamaCpp with importFrom uses the import fallback instead of building', async () => {
  const root = tempDir();
  try {
    const fromDir = path.join(root, 'existing');
    fs.mkdirSync(fromDir, { recursive: true });
    fs.writeFileSync(path.join(fromDir, 'llama-server.exe'), 'MZ');
    let detected = false;
    const result = await buildLlamaCpp({
      launcherRoot: path.join(root, 'deploy'),
      input: { importFrom: fromDir, variant: 'cuda' },
    }, {
      detectToolchain: async () => { detected = true; return OK_TOOLCHAIN; },
      verify: OK_VERIFY,
    });
    assert.equal(result.ok, true);
    assert.equal(result.source, 'imported');
    assert.equal(detected, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
