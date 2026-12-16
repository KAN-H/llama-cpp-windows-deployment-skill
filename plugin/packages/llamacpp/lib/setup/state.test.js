import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { collectSetupState } from './state.js';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-state-'));
}

function fixture() {
  const root = tempDir();
  const launcherRoot = path.join(root, 'deploy');
  const userDataDir = path.join(root, 'userdata');
  fs.mkdirSync(path.join(launcherRoot, 'launcher'), { recursive: true });
  fs.mkdirSync(path.join(launcherRoot, 'models'), { recursive: true });
  fs.writeFileSync(path.join(launcherRoot, 'launcher', 'launcher-models.json'),
    JSON.stringify({ chat_dir: path.join(launcherRoot, 'models') }));
  return { root, launcherRoot, userDataDir, chatDir: path.join(launcherRoot, 'models') };
}

function baseOptions(f, overrides = {}) {
  return {
    launcherRoot: f.launcherRoot,
    userDataDir: f.userDataDir,
    routerBase: 'http://127.0.0.1:8082',
    routerPort: 8082,
    probePort: async () => ({ listening: false }),
    getJson: async () => ({ ok: false, json: null }),
    ...overrides,
  };
}

test('an empty deployment starts at install-llamacpp and marks every step undone', async () => {
  const f = fixture();
  try {
    const state = await collectSetupState(baseOptions(f));
    assert.equal(state.ok, true);
    assert.equal(state.binary.exists, false);
    assert.equal(state.payload.installed, false);
    assert.equal(state.models.models.length, 0);
    assert.equal(state.nextStep, 'install-llamacpp');
    assert.ok(state.steps.every((step) => step.done === false));
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('after binary + payload + model, a missing models-config.ini is the next step (apply-update)', async () => {
  const f = fixture();
  try {
    fs.writeFileSync(path.join(f.launcherRoot, 'llama-server.exe'), 'MZ');
    fs.mkdirSync(f.userDataDir, { recursive: true });
    fs.writeFileSync(path.join(f.userDataDir, 'install-record.json'),
      JSON.stringify({ version: 'version: 1.1.1-dev (build 13263)', build: 'b13263', variant: 'cpu-x64' }));
    fs.writeFileSync(path.join(f.launcherRoot, 'launcher', '.payload.json'), JSON.stringify({
      payloadVersion: 'p', skillVersion: 'v3.17.3', files: { 'llama_hub.py': 'h' }, installedAt: 'T',
    }));
    fs.mkdirSync(path.join(f.chatDir, 'Qwen'), { recursive: true });
    fs.writeFileSync(path.join(f.chatDir, 'Qwen', 'model.gguf'), Buffer.alloc(64));
    const state = await collectSetupState(baseOptions(f, {
      probeContract: async () => ({ ok: true, compatible: true, old: false, missing: [], routerKnobs: true }),
    }));
    assert.equal(state.binary.exists, true);
    assert.equal(state.binary.version, 'version: 1.1.1-dev (build 13263)');
    assert.equal(state.payload.installed, true);
    assert.equal(state.payload.contract.compatible, true);
    assert.equal(state.models.models.length, 1);
    assert.equal(state.config.exists, false);
    assert.equal(state.nextStep, 'apply-update');
    assert.equal(state.steps.find((step) => step.id === 'model').done, false);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('with models-config.ini present, the same deployment moves on to start-router', async () => {
  const f = fixture();
  try {
    fs.writeFileSync(path.join(f.launcherRoot, 'llama-server.exe'), 'MZ');
    fs.writeFileSync(path.join(f.launcherRoot, 'launcher', '.payload.json'), JSON.stringify({
      payloadVersion: 'p', skillVersion: 'v3.17.3', files: { 'llama_hub.py': 'h' }, installedAt: 'T',
    }));
    fs.mkdirSync(path.join(f.chatDir, 'Qwen'), { recursive: true });
    fs.writeFileSync(path.join(f.chatDir, 'Qwen', 'model.gguf'), Buffer.alloc(64));
    fs.writeFileSync(path.join(f.launcherRoot, 'models', 'models-config.ini'), '[*]\n');
    const state = await collectSetupState(baseOptions(f, {
      probeContract: async () => ({ ok: true, compatible: true, old: false, missing: [], routerKnobs: true }),
    }));
    assert.equal(state.config.exists, true);
    assert.equal(state.config.iniPath, path.join(f.launcherRoot, 'models', 'models-config.ini'));
    assert.equal(state.nextStep, 'start-router');
    assert.deepEqual(state.steps.map((step) => [step.id, step.done]), [
      ['binary', true], ['payload', true], ['model', true], ['router', false], ['smoke', false],
    ]);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('an old payload contract blocks the wizard at upgrade-payload with a warning', async () => {
  const f = fixture();
  try {
    fs.writeFileSync(path.join(f.launcherRoot, 'llama-server.exe'), 'MZ');
    fs.writeFileSync(path.join(f.launcherRoot, 'launcher', '.payload.json'), JSON.stringify({
      payloadVersion: 'p', skillVersion: 'v3.16.0', files: {}, installedAt: 'T',
    }));
    const state = await collectSetupState(baseOptions(f, {
      probeContract: async () => ({ ok: true, compatible: false, old: true, missing: ['paramRestore'], hint: '启动器载荷过旧' }),
    }));
    assert.equal(state.nextStep, 'upgrade-payload');
    assert.equal(state.payload.contract.old, true);
    assert.ok(state.warnings.some((item) => item.code === 'launcher_contract_old'));
    assert.equal(state.steps.find((step) => step.id === 'payload').done, false);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('a model with a missing shard stops the wizard at fix-model', async () => {
  const f = fixture();
  try {
    fs.writeFileSync(path.join(f.launcherRoot, 'llama-server.exe'), 'MZ');
    fs.writeFileSync(path.join(f.launcherRoot, 'launcher', '.payload.json'), JSON.stringify({
      payloadVersion: 'p', skillVersion: 'v3.17.3', files: {}, installedAt: 'T',
    }));
    fs.mkdirSync(path.join(f.chatDir, 'Broken'), { recursive: true });
    fs.writeFileSync(path.join(f.chatDir, 'Broken', 'm-00001-of-00002.gguf'), Buffer.alloc(32));
    const state = await collectSetupState(baseOptions(f, {
      probeContract: async () => ({ ok: true, compatible: true, old: false, missing: [] }),
    }));
    assert.equal(state.nextStep, 'fix-model');
    assert.ok(state.warnings.some((item) => item.code === 'missing_shard'));
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('a listening port whose /health is not ok is reported as a port conflict', async () => {
  const f = fixture();
  try {
    fs.writeFileSync(path.join(f.launcherRoot, 'llama-server.exe'), 'MZ');
    fs.writeFileSync(path.join(f.launcherRoot, 'launcher', '.payload.json'), JSON.stringify({
      payloadVersion: 'p', skillVersion: 'v3.17.3', files: {}, installedAt: 'T',
    }));
    fs.mkdirSync(path.join(f.chatDir, 'Qwen'), { recursive: true });
    fs.writeFileSync(path.join(f.chatDir, 'Qwen', 'model.gguf'), Buffer.alloc(64));
    fs.writeFileSync(path.join(f.launcherRoot, 'models', 'models-config.ini'), '[*]\n');
    const state = await collectSetupState(baseOptions(f, {
      probeContract: async () => ({ ok: true, compatible: true, old: false, missing: [] }),
      probePort: async () => ({ listening: true }),
      getJson: async () => ({ ok: false, status: 0, json: null, error: 'ECONNRESET' }),
    }));
    assert.equal(state.router.listening, true);
    assert.equal(state.router.healthy, false);
    assert.equal(state.nextStep, 'port-conflict');
    assert.ok(state.warnings.some((item) => item.code === 'router_port_busy'));
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('a healthy router with a recorded smoke test reaches ready', async () => {
  const f = fixture();
  try {
    fs.writeFileSync(path.join(f.launcherRoot, 'llama-server.exe'), 'MZ');
    fs.writeFileSync(path.join(f.launcherRoot, 'launcher', '.payload.json'), JSON.stringify({
      payloadVersion: 'p', skillVersion: 'v3.17.3', files: {}, installedAt: 'T',
    }));
    fs.mkdirSync(path.join(f.chatDir, 'Qwen'), { recursive: true });
    fs.writeFileSync(path.join(f.chatDir, 'Qwen', 'model.gguf'), Buffer.alloc(64));
    fs.writeFileSync(path.join(f.launcherRoot, 'models', 'models-config.ini'), '[*]\n');
    fs.mkdirSync(f.userDataDir, { recursive: true });
    fs.writeFileSync(path.join(f.userDataDir, 'smoke.json'), JSON.stringify({ ok: true, model: 'Q1', at: 'T' }));
    fs.writeFileSync(path.join(f.userDataDir, 'router.json'), JSON.stringify({ pid: 123, port: 8082 }));
    const state = await collectSetupState(baseOptions(f, {
      probeContract: async () => ({ ok: true, compatible: true, old: false, missing: [] }),
      probePort: async () => ({ listening: true }),
      getJson: async () => ({ ok: true, status: 200, json: { status: 'ok' } }),
    }));
    assert.equal(state.router.healthy, true);
    assert.equal(state.router.managedPid, 123);
    assert.equal(state.nextStep, 'ready');
    assert.ok(state.steps.every((step) => step.done));
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('a missing launcherRoot and unreadable records degrade cleanly', async () => {
  const f = fixture();
  try {
    const noRoot = await collectSetupState({ launcherRoot: '', routerBase: 'http://x', routerPort: 8082 });
    assert.equal(noRoot.ok, false);
    assert.equal(noRoot.code, 'launcher_root_missing');

    fs.writeFileSync(path.join(f.launcherRoot, 'launcher', '.payload.json'), '{broken');
    fs.mkdirSync(f.userDataDir, { recursive: true });
    fs.writeFileSync(path.join(f.userDataDir, 'install-record.json'), '{broken');
    fs.writeFileSync(path.join(f.userDataDir, 'smoke.json'), '{broken');
    const state = await collectSetupState(baseOptions(f, { probeContract: async () => ({ ok: true, old: false, compatible: true, missing: [] }) }));
    assert.equal(state.ok, true);
    assert.equal(state.payload.installed, false);
    assert.equal(state.binary.version, null);
    assert.equal(state.smoke, null);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});
