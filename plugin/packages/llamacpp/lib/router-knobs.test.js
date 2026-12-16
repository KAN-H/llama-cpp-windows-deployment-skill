import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyRouterKnob, planRouterKnob, readRouterKnobs } from './router-knobs.js';

function withFakeLauncher(source, run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-knobs-'));
  fs.writeFileSync(path.join(root, 'fake-launcher.cjs'), source);
  const cfg = {
    launcherRoot: root,
    entryScript: 'fake-launcher.cjs',
    pythonPath: process.execPath,
    timeoutMs: 60000,
    maxOutputChars: 16000,
  };
  return run(cfg).finally(() => fs.rmSync(root, { recursive: true, force: true }));
}

const OLD_LAUNCHER = "process.stderr.write('llama_hub.py: error: unrecognized arguments: --router-params --json\\n'); process.exitCode = 2;\n";

test('a launcher without the router-knob flags reports launcher_contract_old', async () => {
  await withFakeLauncher(OLD_LAUNCHER, async (cfg) => {
    const read = await readRouterKnobs(cfg);
    assert.equal(read.ok, false);
    assert.equal(read.code, 'launcher_contract_old');
    assert.match(read.error, /启动器版本过旧或不兼容/);
    assert.match(read.error, /--router-params/);

    const plan = await planRouterKnob(cfg, { key: 'sleep-idle-seconds', value: '900' });
    assert.equal(plan.ok, false);
    assert.equal(plan.code, 'launcher_contract_old');

    const apply = await applyRouterKnob(cfg, {
      key: 'sleep-idle-seconds', value: '900',
      confirm: { token: 'whatever', expiresAt: Date.now() + 60000, sha: 'x' },
    });
    assert.equal(apply.ok, false);
    assert.equal(apply.code, 'file_changed', 'the local token/sha checks still run before the CLI');
  });
});

test('the plan command flags are detected as unsupported on an old updater', async () => {
  const source = [
    "const args = process.argv.slice(2).join(' ');",
    "if (args.includes('--router-params')) { process.stdout.write(JSON.stringify({ ok: true, knobs: [] })); process.exit(0); }",
    "process.stderr.write('update_launchers.py: error: unrecognized arguments: --router-plan sleep-idle-seconds 900 --json\\n'); process.exitCode = 2;",
  ].join('\n');
  await withFakeLauncher(source, async (cfg) => {
    const read = await readRouterKnobs(cfg);
    assert.equal(read.ok, true);
    const plan = await planRouterKnob(cfg, { key: 'sleep-idle-seconds', value: '900' });
    assert.equal(plan.ok, false);
    assert.equal(plan.code, 'launcher_contract_old');
    assert.match(plan.error, /--router-plan/);
  });
});

test('a capable launcher returns parsed knobs', async () => {
  const source = [
    "process.stdout.write(JSON.stringify({ ok: true, bat: 'models-config.bat', knobs: [{ key: 'sleep-idle-seconds', label: '空闲休眠', kind: 'int', help: 'h', value: 300 }] }));",
  ].join('\n');
  await withFakeLauncher(source, async (cfg) => {
    const read = await readRouterKnobs(cfg);
    assert.equal(read.ok, true);
    assert.equal(read.bat, 'models-config.bat');
    assert.deepEqual(read.knobs, [{ key: 'sleep-idle-seconds', label: '空闲休眠', kind: 'int', help: 'h', value: '300' }]);
  });
});
