import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildCommandLine, cudaArchitecture, detectToolchain, findBuiltServer } from './toolchain.js';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-toolchain-'));
}

test('compute capabilities map to CMake CUDA architecture tokens', () => {
  assert.equal(cudaArchitecture('12.0'), '120');
  assert.equal(cudaArchitecture('120'), '120');
  assert.equal(cudaArchitecture('8.6'), '86');
  assert.equal(cudaArchitecture(''), null);
  assert.equal(cudaArchitecture('native'), null);
});

test('the build command calls vcvars64 and cmake in one cmd line with CUDA arch', () => {
  const line = buildCommandLine({
    variant: 'cuda', arch: '12.0', sourceDir: 'C:/src/llama.cpp', buildDir: 'C:/tmp/build',
    vcvars64: 'C:/VS/VC/Auxiliary/Build/vcvars64.bat', jobs: 8,
  });
  assert.match(line, /^call ".*vcvars64\.bat" >nul && cmake /);
  assert.match(line, /-DGGML_CUDA=ON/);
  assert.match(line, /-DCMAKE_CUDA_ARCHITECTURES=120/);
  assert.match(line, /-DLLAMA_BUILD_SERVER=ON/);
  assert.match(line, /-DLLAMA_BUILD_TESTS=OFF/);
  assert.match(line, /cmake --build ".*" --config Release --target llama-server -j 8$/);
  assert.equal(line.includes('\n'), false, 'must be a single cmd.exe line');
});

test('the CPU variant disables CUDA and tolerates a missing architecture', () => {
  const line = buildCommandLine({
    variant: 'cpu', sourceDir: 'C:/src', buildDir: 'C:/b', vcvars64: 'C:/VS/vcvars64.bat',
  });
  assert.match(line, /-DGGML_CUDA=OFF/);
  assert.equal(/-DCMAKE_CUDA_ARCHITECTURES/.test(line), false);
  assert.equal(/ -j /.test(line), false);

  const cudaNoArch = buildCommandLine({
    variant: 'cuda', sourceDir: 'C:/src', buildDir: 'C:/b', vcvars64: 'C:/VS/vcvars64.bat',
  });
  assert.match(cudaNoArch, /-DCMAKE_CUDA_ARCHITECTURES=native/);
});

test('buildCommandLine refuses missing required inputs', () => {
  assert.throws(() => buildCommandLine({ variant: 'cpu', sourceDir: '', buildDir: 'b', vcvars64: 'v' }), /sourceDir/);
  assert.throws(() => buildCommandLine({ variant: 'cpu', sourceDir: 's', buildDir: 'b', vcvars64: '' }), /vcvars64/);
});

test('a complete toolchain is detected through vswhere plus version probes', async () => {
  const root = tempDir();
  try {
    const vsInstall = path.join(root, 'VS');
    const vcvars = path.join(vsInstall, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat');
    fs.mkdirSync(path.dirname(vcvars), { recursive: true });
    fs.writeFileSync(vcvars, '@echo off\n');
    const vswhere = path.join(root, 'pf86', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
    fs.mkdirSync(path.dirname(vswhere), { recursive: true });
    fs.writeFileSync(vswhere, '');
    const env = { 'ProgramFiles(x86)': path.join(root, 'pf86'), ProgramFiles: path.join(root, 'pf') };

    const run = async (command, args) => {
      if (command === vswhere) return { status: 0, stdout: `${vsInstall}\r\n`, stderr: '' };
      if (command === 'cmake') return { status: 0, stdout: 'cmake version 4.1.0\n', stderr: '' };
      if (command === 'ninja') return { status: 0, stdout: '1.13.1\n', stderr: '' };
      if (command === 'nvcc') return { status: 0, stdout: 'Cuda compilation tools, release 13.3, V13.3.1\n', stderr: '' };
      if (command === 'git') return { status: 0, stdout: 'git version 2.53.0.windows.1\n', stderr: '' };
      return { status: 1, stdout: '', stderr: 'not found' };
    };
    const toolchain = await detectToolchain({ run, env, platform: 'win32', variant: 'cuda' });
    assert.equal(toolchain.ok, true);
    assert.equal(toolchain.vs.vcvars64, vcvars);
    assert.equal(toolchain.cmake.version, '4.1.0');
    assert.equal(toolchain.ninja.version, '1.13.1');
    assert.equal(toolchain.cuda.version, '13.3');
    assert.deepEqual(toolchain.missing, []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('missing tools are listed with installation guidance instead of a generic failure', async () => {
  const root = tempDir();
  try {
    const env = { 'ProgramFiles(x86)': path.join(root, 'nope'), ProgramFiles: path.join(root, 'nope2') };
    const run = async () => ({ status: 1, stdout: '', stderr: 'not found' });
    const toolchain = await detectToolchain({ run, env, platform: 'win32', variant: 'cuda' });
    assert.equal(toolchain.ok, false);
    assert.deepEqual(toolchain.missing, ['vs', 'cmake', 'ninja', 'cuda']);
    assert.equal(toolchain.hints.length, 4);
    assert.match(toolchain.hints.join('\n'), /Visual Studio 2022/);
    assert.match(toolchain.hints.join('\n'), /CUDA Toolkit/);

    const cpu = await detectToolchain({ run, env, platform: 'win32', variant: 'cpu' });
    assert.deepEqual(cpu.missing, ['vs', 'cmake', 'ninja'], 'CPU build does not require CUDA');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('VS-bundled cmake and ninja are found when they are not on PATH', async () => {
  const root = tempDir();
  try {
    const vsInstall = path.join(root, 'VS');
    const extras = path.join(vsInstall, 'Common7', 'IDE', 'CommonExtensions', 'Microsoft', 'CMake');
    fs.mkdirSync(path.join(extras, 'CMake', 'bin'), { recursive: true });
    fs.mkdirSync(path.join(extras, 'Ninja'), { recursive: true });
    const cmakeExe = path.join(extras, 'CMake', 'bin', 'cmake.exe');
    const ninjaExe = path.join(extras, 'Ninja', 'ninja.exe');
    fs.writeFileSync(cmakeExe, '');
    fs.writeFileSync(ninjaExe, '');
    const vcvars = path.join(vsInstall, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat');
    fs.mkdirSync(path.dirname(vcvars), { recursive: true });
    fs.writeFileSync(vcvars, '');
    const vswhere = path.join(root, 'pf86', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
    fs.mkdirSync(path.dirname(vswhere), { recursive: true });
    fs.writeFileSync(vswhere, '');
    const env = { 'ProgramFiles(x86)': path.join(root, 'pf86'), ProgramFiles: path.join(root, 'pf') };
    const run = async (command) => {
      if (command === vswhere) return { status: 0, stdout: `${vsInstall}\n`, stderr: '' };
      if (command === cmakeExe) return { status: 0, stdout: 'cmake version 3.31.0\n', stderr: '' };
      if (command === ninjaExe) return { status: 0, stdout: '1.12.0\n', stderr: '' };
      return { status: 1, stdout: '', stderr: 'ENOENT' };
    };
    const toolchain = await detectToolchain({ run, env, platform: 'win32', variant: 'cpu' });
    assert.equal(toolchain.ok, true);
    assert.equal(toolchain.cmake.path, cmakeExe);
    assert.equal(toolchain.ninja.path, ninjaExe);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('findBuiltServer looks in the Ninja output directory', () => {
  const root = tempDir();
  try {
    assert.equal(findBuiltServer(root), null);
    fs.mkdirSync(path.join(root, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(root, 'bin', 'llama-server.exe'), '');
    assert.equal(findBuiltServer(root), path.join(root, 'bin', 'llama-server.exe'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
