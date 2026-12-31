import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCore } from './core.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = path.join(here, '..', 'skill', 'scripts', 'launcher_gen');
const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');

function modelHeader(ctx) {
  const u32 = (n) => { const out = Buffer.alloc(4); out.writeUInt32LE(n); return out; };
  const u64 = (n) => { const out = Buffer.alloc(8); out.writeBigUInt64LE(BigInt(n)); return out; };
  const text = (value) => { const out = Buffer.from(value); return Buffer.concat([u64(out.length), out]); };
  return Buffer.concat([
    Buffer.from('GGUF'), u32(3), u64(0), u64(2),
    text('general.architecture'), u32(8), text('test'),
    text('test.context_length'), u32(4), u32(ctx),
  ]);
}

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-param-contract-'));
  const launcher = path.join(root, 'launcher');
  const chat = path.join(root, 'models');
  fs.mkdirSync(launcher);
  fs.mkdirSync(path.join(chat, 'Example'), { recursive: true });
  fs.writeFileSync(path.join(chat, 'Example', 'model.gguf'), modelHeader(131072));
  for (const name of ['llama_hub.py', 'update_launchers.py']) {
    fs.copyFileSync(path.join(source, name), path.join(launcher, name));
  }
  fs.writeFileSync(path.join(launcher, 'launcher-models.json'), JSON.stringify({ chat_dir: chat }));
  const overrides = path.join(launcher, 'preset-overrides.json');
  fs.writeFileSync(overrides, JSON.stringify({
    global: { 'ctx-size': 65536, 'cache-type-k': 'q8_0' },
    models: {
      Example: {
        id: 'Example-64K',
        params: { 'batch-size': 512 },
        tuning: { vram: { kv_kib_per_token: 10, layers: 40 } },
      },
    },
  }));
  const run = (...args) => spawnSync(python, [path.join(launcher, 'llama_hub.py'), ...args], {
    cwd: root,
    env: { ...process.env, LAUNCHER_DIR: launcher, CHAT_DIR: chat, PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1' },
    encoding: 'utf8',
    timeout: 30000,
  });
  return { root, launcher, chat, overrides, run };
}

const sha256 = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

/** A launcher backup as the generator names it, so restore has a real target. */
function seedBackup(f, content, name = 'preset-overrides.json.bak-20260101-000000') {
  const dir = path.join(f.launcher, 'backup');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, content);
  fs.utimesSync(file, new Date(2026, 0, 1, 0, 0, 0), new Date(2026, 0, 1, 0, 0, 0));
  return { dir, file, name };
}

function initializeGeneratedLauncher(f) {
  const entry = {
    label: 'Example', goto: 'RUN_EXAMPLE', body: ':RUN_EXAMPLE\r\nexit /b', dirs: ['Example'], drafts: [],
  };
  fs.writeFileSync(path.join(f.launcher, 'launcher-models.json'), JSON.stringify({
    chat_dir: f.chat,
    family: { default: 'qwen' },
    launchers: {
      qwen: {
        script: 'start-Qwen-Launcher.bat', encoding: 'ascii', head: '@echo off', region: [],
        menu_open: ':menu', menu_lines: ['{ITEM0}', '{DISP0}', '{EXITLINE}', '{EXITDISP}', '{PROMPT}'],
        item_tpl: 'echo {N}) {LABEL}', dispatch_tpl: 'if "%c%"=="{N}" goto {GOTO}',
        exit_line_tpl: 'echo {EXIT}) Exit', exit_dispatch_tpl: 'if "%c%"=="{EXIT}" exit /b',
        prompt_tpl: 'set /p c="Choice [1-{MAX}]: "', post_dispatch: 'goto :eof',
        entries: [entry], trailing_newline: true,
      },
    },
  }));
  fs.writeFileSync(path.join(f.launcher, 'start-Qwen-Launcher.bat'), '@echo off\r\n');
  const overrides = JSON.parse(fs.readFileSync(f.overrides, 'utf8'));
  overrides.ini_path = path.join(f.chat, 'models-config.ini');
  fs.writeFileSync(f.overrides, JSON.stringify(overrides));
  const result = f.run('--fix-moe', '--yes');
  assert.equal(result.status, 0, `${result.error || ''}\n${result.stderr}\n${result.stdout}`);
  assert.equal(fs.existsSync(overrides.ini_path), true, result.stdout);
  return overrides.ini_path;
}

test('structured preview reports effective parameters without modifying data or assuming a GPU', () => {
  const f = fixture();
  try {
    const before = fs.readFileSync(f.overrides);
    const result = f.run('--params-preview', '--json');
    assert.equal(result.status, 0, `${result.error || ''}\n${result.stderr}\n${result.stdout}`);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.ok, true);
    const model = payload.models.find((row) => row.rel === 'Example');
    assert.equal(model.id, 'Example-64K');
    assert.equal(model.tunables.find((item) => item.key === 'ctx-size').effective, 65536);
    assert.equal(model.tunables.find((item) => item.key === 'batch-size').effective, 512);
    assert.equal(model.vram, null, 'a machine-specific calibration is not a GPU safety verdict');
    assert.deepEqual(fs.readFileSync(f.overrides), before);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('panel commands use the selected launcher and its registered models, not inherited deployment paths', async () => {
  const selected = fixture();
  const other = fixture();
  const previousLauncher = process.env.LAUNCHER_DIR;
  const previousChat = process.env.CHAT_DIR;
  try {
    const otherData = JSON.parse(fs.readFileSync(other.overrides, 'utf8'));
    otherData.models.Example.id = 'Other-64K';
    fs.writeFileSync(other.overrides, JSON.stringify(otherData));
    fs.writeFileSync(path.join(other.chat, 'Example', 'model.gguf'), modelHeader(32768));
    const before = fs.readFileSync(other.overrides);
    process.env.LAUNCHER_DIR = other.launcher;
    process.env.CHAT_DIR = other.chat;
    const core = createCore({ config: { launcherRoot: selected.root, pythonPath: process.env.PYTHON || '' } });
    const result = await core.handlers.runAction({ action: 'params-json' });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.result.data.models[0].id, 'Example-64K');
    assert.equal(result.result.data.models[0].ctxTrain, 131072);
    assert.deepEqual(fs.readFileSync(other.overrides), before);
  } finally {
    if (previousLauncher === undefined) delete process.env.LAUNCHER_DIR;
    else process.env.LAUNCHER_DIR = previousLauncher;
    if (previousChat === undefined) delete process.env.CHAT_DIR;
    else process.env.CHAT_DIR = previousChat;
    fs.rmSync(selected.root, { recursive: true, force: true });
    fs.rmSync(other.root, { recursive: true, force: true });
  }
});

test('malformed parameter data is reported as an error instead of an empty successful preview', async () => {
  const f = fixture();
  try {
    const core = createCore({ config: { launcherRoot: f.root, pythonPath: process.env.PYTHON || '' } });
    for (const invalid of ['{"models": []}', '{"models":']) {
      fs.writeFileSync(f.overrides, invalid);
      const result = await core.handlers.runAction({ action: 'params-json' });
      assert.equal(result.ok, false, JSON.stringify(result));
      assert.equal(result.code, 'invalid_overrides');
      assert.equal(fs.readFileSync(f.overrides, 'utf8'), invalid);
    }
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('parameter preflight validates a real launcher change without writing', async () => {
  const f = fixture();
  try {
    const before = fs.readFileSync(f.overrides);
    const core = createCore({ config: { launcherRoot: f.root, pythonPath: process.env.PYTHON || '' } });
    const result = await core.handlers.planParam({ rel: 'Example', key: 'ctx-size', value: 32768 });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.plan.new, 32768);
    assert.equal(result.plan.effectiveOld, 65536);
    assert.deepEqual(result.plan.idChange, { old: 'Example-64K', new: 'Example-32K', aliasAdd: 'Example-64K' });
    assert.equal(result.plan.vram, null);
    assert.ok(result.token);
    assert.deepEqual(fs.readFileSync(f.overrides), before);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('parameter preflight rejects invalid values and absent overrides without writing', async () => {
  const f = fixture();
  try {
    const before = fs.readFileSync(f.overrides);
    const core = createCore({ config: { launcherRoot: f.root, pythonPath: process.env.PYTHON || '' } });
    for (const [input, code] of [
      [{ rel: 'Example', key: 'ctx-size', value: 262144 }, 'out_of_range'],
      [{ rel: 'Example', key: 'batch-size', value: '12.5' }, 'not_integer'],
      [{ rel: 'Example', key: 'cache-type-k', value: 'bad' }, 'invalid_value'],
      [{ rel: 'Example', key: 'ctx-size', unset: true }, 'no_override'],
      [{ rel: 'Example', key: 'unknown', value: 1 }, 'key_unknown'],
      [{ rel: 'Missing', key: 'ctx-size', value: 8192 }, 'model_not_found'],
    ]) {
      const result = await core.handlers.planParam(input);
      assert.equal(result.ok, false, JSON.stringify(result));
      assert.equal(result.code, code);
    }
    assert.deepEqual(fs.readFileSync(f.overrides), before);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('confirmed parameter writes preserve distinct backups and the previous model ID', async () => {
  const f = fixture();
  try {
    const original = fs.readFileSync(f.overrides);
    const core = createCore({
      config: { launcherRoot: f.root, pythonPath: process.env.PYTHON || '', allowLauncherWrites: true },
    });
    const input = { rel: 'Example', key: 'ctx-size', value: 32768 };
    const planned = await core.handlers.planParam(input);
    assert.equal(planned.ok, true, JSON.stringify(planned));
    const written = await core.handlers.applyParam({
      ...input,
      confirm: { token: planned.token, expiresAt: planned.expiresAt, sha: planned.overridesSha256 },
    });
    assert.equal(written.ok, true, JSON.stringify(written));
    assert.deepEqual(fs.readFileSync(written.backup), original);
    const first = fs.readFileSync(f.overrides);
    const model = JSON.parse(first).models.Example;
    assert.equal(model.params['ctx-size'], 32768);
    assert.equal(model.id, 'Example-32K');
    assert.ok(model.alias.includes('Example-64K'));

    const secondInput = { rel: 'Example', key: 'batch-size', value: 1024 };
    const secondPlan = await core.handlers.planParam(secondInput);
    const secondWrite = await core.handlers.applyParam({
      ...secondInput,
      confirm: { token: secondPlan.token, expiresAt: secondPlan.expiresAt, sha: secondPlan.overridesSha256 },
    });
    assert.equal(secondWrite.ok, true, JSON.stringify(secondWrite));
    assert.notEqual(secondWrite.backup, written.backup);
    assert.deepEqual(fs.readFileSync(secondWrite.backup), first);
    assert.deepEqual(fs.readFileSync(written.backup), original);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('parameter changes made after preflight are rejected by the panel and launcher', async () => {
  const f = fixture();
  try {
    const core = createCore({
      config: { launcherRoot: f.root, pythonPath: process.env.PYTHON || '', allowLauncherWrites: true },
    });
    const input = { rel: 'Example', key: 'batch-size', value: 1024 };
    const plan = await core.handlers.planParam(input);
    assert.equal(plan.ok, true, JSON.stringify(plan));
    const changed = Buffer.from('{"global":{},"models":{"Example":{"id":"other","params":{}}}}\n');
    fs.writeFileSync(f.overrides, changed);
    const result = await core.handlers.applyParam({
      ...input,
      confirm: { token: plan.token, expiresAt: plan.expiresAt, sha: plan.overridesSha256 },
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'file_changed');
    const direct = f.run('--param-set', 'Example', 'batch-size', '1024', '--json', '--yes',
      '--expected-sha', plan.overridesSha256);
    assert.equal(direct.status, 1, direct.stderr);
    assert.equal(JSON.parse(direct.stdout).error.code, 'file_changed');
    assert.deepEqual(fs.readFileSync(f.overrides), changed);
    assert.equal(fs.existsSync(path.join(f.launcher, 'backup')), false);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('a failed real rebuild restores the original overrides from the returned backup', async () => {
  const f = fixture();
  try {
    const original = fs.readFileSync(f.overrides);
    const core = createCore({
      config: { launcherRoot: f.root, pythonPath: process.env.PYTHON || '', allowLauncherWrites: true },
    });
    const input = { rel: 'Example', key: 'batch-size', value: 1024 };
    const plan = await core.handlers.planParam(input);
    const result = await core.handlers.applyParam({
      ...input, rebuild: true,
      confirm: { token: plan.token, expiresAt: plan.expiresAt, sha: plan.overridesSha256 },
    });
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.equal(result.code, 'rebuild_failed_recovery_failed');
    assert.equal(result.rolledBack, true);
    assert.deepEqual(fs.readFileSync(f.overrides), original);
    assert.deepEqual(fs.readFileSync(result.write.backup), original);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('a failed rebuild does not overwrite a later parameter write', async () => {
  const f = fixture();
  try {
    const config = { launcherRoot: f.root, pythonPath: process.env.PYTHON || '', allowLauncherWrites: true };
    const other = createCore({ config });
    let concurrentBytes;
    let rebuildCalls = 0;
    const core = createCore({
      config,
      services: {
        runHubCommand: async () => {
          rebuildCalls += 1;
          if (rebuildCalls === 1) {
            const input = { rel: 'Example', key: 'ctx-size', value: 32768 };
            const plan = await other.handlers.planParam(input);
            assert.equal(plan.ok, true, JSON.stringify(plan));
            const write = await other.handlers.applyParam({
              ...input,
              confirm: { token: plan.token, expiresAt: plan.expiresAt, sha: plan.overridesSha256 },
            });
            assert.equal(write.ok, true, JSON.stringify(write));
            concurrentBytes = fs.readFileSync(f.overrides);
          }
          return { ok: false, exitCode: 1, elapsedMs: 1, text: 'rebuild failed' };
        },
      },
    });
    const input = { rel: 'Example', key: 'batch-size', value: 1024 };
    const plan = await core.handlers.planParam(input);
    const result = await core.handlers.applyParam({
      ...input, rebuild: true,
      confirm: { token: plan.token, expiresAt: plan.expiresAt, sha: plan.overridesSha256 },
    });
    assert.deepEqual(fs.readFileSync(f.overrides), concurrentBytes);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'rebuild_failed_rollback_failed');
    assert.equal(result.rollback.code, 'file_changed');
    assert.equal(result.rolledBack, false);
    assert.equal(rebuildCalls, 1);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('a missing generated Router ini is recreated even when the menus have not changed', () => {
  const f = fixture();
  try {
    const ini = initializeGeneratedLauncher(f);
    fs.unlinkSync(ini);
    const result = f.run('--fix-moe', '--yes');
    assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}`);
    assert.equal(fs.existsSync(ini), true, result.stdout);
    assert.match(fs.readFileSync(ini, 'utf8'), /\[Example-64K\]/);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('parameter restore refuses to overwrite a file changed after the write', () => {
  const f = fixture();
  try {
    const original = fs.readFileSync(f.overrides);
    const backup = seedBackup(f, original);
    const written = Buffer.from('{"global":{},"models":{}}\n');
    fs.writeFileSync(f.overrides, written);
    const args = ['--param-restore', backup.name, '--expected-sha', sha256(written),
      '--backup-sha', sha256(original), '--json', '--yes'];

    const later = Buffer.from('{"global":{"ctx-size":1},"models":{}}\n');
    fs.writeFileSync(f.overrides, later);
    const refused = f.run(...args);
    assert.equal(refused.status, 1, refused.stdout);
    assert.equal(JSON.parse(refused.stdout).error.code, 'file_changed');
    assert.deepEqual(fs.readFileSync(f.overrides), later, 'a later edit must survive a failed rollback');
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('parameter restore rebuilds the file from an intact backup and keeps its timestamp', () => {
  const f = fixture();
  try {
    const original = fs.readFileSync(f.overrides);
    const backup = seedBackup(f, original);
    const written = Buffer.from('{"global":{},"models":{}}\n');
    fs.writeFileSync(f.overrides, written);
    const result = f.run('--param-restore', backup.name, '--expected-sha', sha256(written),
      '--backup-sha', sha256(original), '--json', '--yes');
    assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}`);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.ok, true);
    assert.deepEqual(fs.readFileSync(f.overrides), original);
    assert.equal(fs.statSync(f.overrides).mtimeMs, fs.statSync(backup.file).mtimeMs);
    const forensic = fs.readdirSync(backup.dir).filter((name) => name !== backup.name);
    assert.equal(forensic.length, 1, 'the abandoned version is kept for investigation');
    assert.deepEqual(fs.readFileSync(path.join(backup.dir, forensic[0])), written);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('parameter restore rejects a tampered backup, a foreign name and a missing hash', () => {
  const f = fixture();
  try {
    const original = fs.readFileSync(f.overrides);
    const backup = seedBackup(f, original);
    const written = Buffer.from('{"global":{},"models":{}}\n');
    fs.writeFileSync(f.overrides, written);
    const shared = ['--json', '--yes'];

    fs.writeFileSync(backup.file, Buffer.from('{"models":{}}\n'));
    const tampered = f.run('--param-restore', backup.name, '--expected-sha', sha256(written),
      '--backup-sha', sha256(original), ...shared);
    assert.equal(tampered.status, 1);
    assert.equal(JSON.parse(tampered.stdout).error.code, 'backup_changed');

    fs.writeFileSync(backup.file, original);
    const outside = seedBackup(f, original, '../../outside.json');
    const traversal = f.run('--param-restore', outside.name, '--expected-sha', sha256(written),
      '--backup-sha', sha256(original), ...shared);
    assert.equal(traversal.status, 1);
    assert.equal(JSON.parse(traversal.stdout).error.code, 'bad_backup_path');

    const noHash = f.run('--param-restore', backup.name, '--expected-sha', 'nope',
      '--backup-sha', sha256(original), ...shared);
    assert.equal(noHash.status, 1);
    assert.equal(JSON.parse(noHash.stdout).error.code, 'bad_request');

    const noYes = f.run('--param-restore', backup.name, '--expected-sha', sha256(written),
      '--backup-sha', sha256(original), '--json');
    assert.equal(noYes.status, 1);
    assert.equal(JSON.parse(noYes.stdout).error.code, 'confirm_required');

    assert.deepEqual(fs.readFileSync(f.overrides), written, 'no refused restore may touch the file');
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('parameter write and successful rebuild update the generated Router ini', async () => {
  const f = fixture();
  try {
    const ini = initializeGeneratedLauncher(f);
    const original = fs.readFileSync(f.overrides);
    const core = createCore({
      config: { launcherRoot: f.root, pythonPath: process.env.PYTHON || '', allowLauncherWrites: true },
    });
    const input = { rel: 'Example', key: 'batch-size', value: 1024 };
    const plan = await core.handlers.planParam(input);
    assert.equal(plan.ok, true, JSON.stringify(plan));
    const result = await core.handlers.applyParam({
      ...input, rebuild: true,
      confirm: { token: plan.token, expiresAt: plan.expiresAt, sha: plan.overridesSha256 },
    });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.applied, true);
    assert.deepEqual(fs.readFileSync(result.backup), original);
    assert.match(fs.readFileSync(ini, 'utf8'), /batch-size = 1024/);
    assert.equal(JSON.parse(fs.readFileSync(f.overrides, 'utf8')).models.Example.params['batch-size'], 1024);
    assert.equal(result.pendingRebuild, false);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('Qwen4 engram tunables expose choice/str validation and launcher-provided options', () => {
  const f = fixture();
  try {
    const preview = f.run('--params-preview', '--json');
    assert.equal(preview.status, 0, `${preview.error || ''}\n${preview.stderr}\n${preview.stdout}`);
    const model = JSON.parse(preview.stdout).models.find((row) => row.rel === 'Example');
    const byKey = Object.fromEntries(model.tunables.map((item) => [item.key, item]));
    assert.equal(byKey['load-mode'].kind, 'choice');
    assert.deepEqual(byKey['load-mode'].options, ['auto', 'none', 'mmap', 'dio']);
    assert.equal(byKey['load-mode'].limits, null);
    assert.equal(byKey['load-mode'].kvOptions, null);
    assert.deepEqual(byKey['lazy-mode'].options, ['auto', 'on', 'off']);
    assert.equal(byKey['override-tensor'].kind, 'str');
    assert.equal(byKey['override-tensor'].limits, null);
    assert.equal(byKey['override-tensor'].options, null);

    const plan = f.run('--param-plan', 'Example', 'load-mode', 'auto', '--json');
    assert.equal(plan.status, 0, plan.stdout + plan.stderr);
    const planJson = JSON.parse(plan.stdout);
    assert.equal(planJson.ok, true);
    assert.equal(planJson.new, 'auto');
    assert.deepEqual(planJson.options, ['auto', 'none', 'mmap', 'dio']);

    const badChoice = f.run('--param-plan', 'Example', 'load-mode', 'bogus', '--json');
    assert.equal(badChoice.status, 1);
    assert.equal(JSON.parse(badChoice.stdout).error.code, 'invalid_value');

    const badTensor = f.run('--param-plan', 'Example', 'override-tensor', 'hello world', '--json');
    assert.equal(badTensor.status, 1);
    assert.equal(JSON.parse(badTensor.stdout).error.code, 'invalid_value');

    const tensor = f.run('--param-plan', 'Example', 'override-tensor', 'per_layer_token_embd=CPU', '--json');
    assert.equal(tensor.status, 0, tensor.stdout + tensor.stderr);
    assert.equal(JSON.parse(tensor.stdout).new, 'per_layer_token_embd=CPU');
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('all 18 tunables expose their limits; new plan warnings stay generic', () => {
  const f = fixture();
  try {
    const preview = f.run('--params-preview', '--json');
    assert.equal(preview.status, 0, preview.stdout + preview.stderr);
    const model = JSON.parse(preview.stdout).models.find((row) => row.rel === 'Example');
    assert.equal(model.tunables.length, 18);
    const byKey = Object.fromEntries(model.tunables.map((item) => [item.key, item]));
    assert.equal(byKey.lora.kind, 'str');
    assert.equal(byKey.lora.limits, null);
    const limits = (key) => byKey[key].limits;
    assert.deepEqual(limits('ubatch-size'), { min: 32, max: 4096 });
    assert.deepEqual(limits('parallel'), { min: 1, max: 8 });
    assert.deepEqual(limits('spec-draft-n-max'), { min: 1, max: 8 });
    assert.deepEqual(limits('spec-draft-n-ubatch'), { min: 0, max: 4096 });
    assert.deepEqual(limits('reasoning-budget'), { min: 0, max: 32768 });
    assert.deepEqual(limits('image-max-tokens'), { min: 0, max: 16384 });
    assert.deepEqual(limits('image-min-tokens'), { min: 0, max: 16384 });
    assert.deepEqual(limits('cache-ram'), { min: 0, max: 65536 });
    assert.deepEqual(limits('ctx-checkpoints'), { min: 0, max: 256 });

    const adapter = path.join(f.root, 'adapter.gguf');
    fs.writeFileSync(adapter, '');
    const lora = f.run('--param-plan', 'Example', 'lora', adapter, '--json');
    assert.equal(lora.status, 0, lora.stdout + lora.stderr);
    assert.equal(JSON.parse(lora.stdout).new, adapter);
    const missingLora = f.run('--param-plan', 'Example', 'lora', path.join(f.root, 'missing.gguf'), '--json');
    assert.equal(missingLora.status, 1);
    assert.equal(JSON.parse(missingLora.stdout).error.code, 'invalid_value');

    const bad = f.run('--param-plan', 'Example', 'parallel', '9', '--json');
    assert.equal(bad.status, 1);
    assert.equal(JSON.parse(bad.stdout).error.code, 'out_of_range');

    const image = f.run('--param-plan', 'Example', 'image-max-tokens', '1024', '--json');
    assert.equal(image.status, 0, image.stdout + image.stderr);
    assert.equal(JSON.parse(image.stdout).new, 1024);

    const draft = f.run('--param-plan', 'Example', 'spec-draft-n-max', '2', '--json');
    assert.equal(draft.status, 0, draft.stdout + draft.stderr);
    assert.ok(JSON.parse(draft.stdout).warnings.some((w) => w.includes('spec-type')));

    const host = f.run('--param-plan', 'Example', 'cache-ram', '1024', '--json');
    assert.equal(host.status, 0, host.stdout + host.stderr);
    const hostWarnings = JSON.parse(host.stdout).warnings;
    assert.ok(hostWarnings.some((w) => w.includes('主机内存')));
    assert.ok(hostWarnings.some((w) => w.includes('合计约')));
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});
