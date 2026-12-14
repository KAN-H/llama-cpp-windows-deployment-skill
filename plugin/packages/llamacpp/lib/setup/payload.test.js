import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  installPayload, planPayloadInstall, probeLauncherContract, readSkillVersion, PAYLOAD_FILES, PAYLOAD_RECORD,
} from './payload.js';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-payload-'));
}

/** A tiny skill tree mirroring the real relative paths in PAYLOAD_FILES. */
function makeSkill(root, overrides = {}) {
  const skill = path.join(root, 'skill');
  for (const item of PAYLOAD_FILES) {
    const file = path.join(skill, item.source);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, overrides[item.source] ?? `content of ${item.source}\n`);
  }
  fs.writeFileSync(path.join(skill, 'SKILL.md'), '# t\n\n> **版本**: v3.17.3 | x\n');
  return skill;
}

function fixture() {
  const root = tempDir();
  const skill = makeSkill(root);
  const launcherRoot = path.join(root, 'deploy');
  fs.mkdirSync(path.join(launcherRoot, 'launcher'), { recursive: true });
  return { root, skill, launcherRoot, launcherDir: path.join(launcherRoot, 'launcher') };
}

test('a dry-run plan lists creates and writes nothing', () => {
  const f = fixture();
  try {
    const plan = planPayloadInstall({ launcherRoot: f.launcherRoot, skillRoot: f.skill });
    assert.equal(plan.ok, true);
    assert.equal(plan.skillVersion, 'v3.17.3');
    assert.equal(plan.changes.length, PAYLOAD_FILES.length);
    assert.ok(plan.changes.every((entry) => entry.action === 'create'));
    assert.equal(plan.upToDate, false);
    assert.deepEqual(fs.readdirSync(f.launcherDir), []);

    const dry = installPayload({ launcherRoot: f.launcherRoot, skillRoot: f.skill });
    assert.equal(dry.dryRun, true);
    assert.equal(dry.applied, false);
    assert.deepEqual(fs.readdirSync(f.launcherDir), []);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('apply installs every manifest file and records payloadVersion + hashes', () => {
  const f = fixture();
  try {
    const result = installPayload({ launcherRoot: f.launcherRoot, skillRoot: f.skill, apply: true });
    assert.equal(result.ok, true);
    assert.equal(result.applied, true);
    assert.equal(result.changed.length, PAYLOAD_FILES.length);
    for (const item of PAYLOAD_FILES) {
      const dest = path.join(f.launcherDir, item.dest);
      assert.ok(fs.existsSync(dest), `${item.dest} installed`);
    }
    const record = JSON.parse(fs.readFileSync(path.join(f.launcherDir, PAYLOAD_RECORD), 'utf8'));
    assert.equal(record.skillVersion, 'v3.17.3');
    assert.match(record.payloadVersion, /^[a-f0-9]{64}$/);
    assert.equal(Object.keys(record.files).length, PAYLOAD_FILES.length);
    assert.deepEqual(record.files, result.payload.files);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('installing twice is idempotent: no files rewritten, installedAt kept', () => {
  const f = fixture();
  try {
    const first = installPayload({ launcherRoot: f.launcherRoot, skillRoot: f.skill, apply: true });
    const recordPath = path.join(f.launcherDir, PAYLOAD_RECORD);
    const firstRecord = fs.readFileSync(recordPath, 'utf8');
    const beforeStat = fs.statSync(path.join(f.launcherDir, 'llama_hub.py')).mtimeMs;

    const plan = planPayloadInstall({ launcherRoot: f.launcherRoot, skillRoot: f.skill });
    assert.equal(plan.upToDate, true);
    assert.equal(plan.changes.length, 0);
    assert.equal(plan.conflicts.length, 0);

    const second = installPayload({ launcherRoot: f.launcherRoot, skillRoot: f.skill, apply: true });
    assert.equal(second.ok, true);
    assert.deepEqual(second.changed, []);
    assert.equal(fs.readFileSync(recordPath, 'utf8'), firstRecord);
    assert.equal(fs.statSync(path.join(f.launcherDir, 'llama_hub.py')).mtimeMs, beforeStat);
    assert.equal(second.payload.installedAt, first.payload.installedAt);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('a user-modified installed file is a conflict and is not silently overwritten', () => {
  const f = fixture();
  try {
    installPayload({ launcherRoot: f.launcherRoot, skillRoot: f.skill, apply: true });
    const target = path.join(f.launcherDir, 'llama_hub.py');
    fs.writeFileSync(target, '# my local tweak\n');
    const plan = planPayloadInstall({ launcherRoot: f.launcherRoot, skillRoot: f.skill });
    assert.equal(plan.conflicts.length, 1);
    assert.equal(plan.conflicts[0].name, 'llama_hub.py');

    const refused = installPayload({ launcherRoot: f.launcherRoot, skillRoot: f.skill, apply: true });
    assert.equal(refused.ok, false);
    assert.equal(refused.code, 'payload_conflict');
    assert.match(refused.error, /llama_hub\.py/);
    assert.equal(fs.readFileSync(target, 'utf8'), '# my local tweak\n', 'bytes untouched on refusal');

    const forced = installPayload({ launcherRoot: f.launcherRoot, skillRoot: f.skill, apply: true, force: true });
    assert.equal(forced.ok, true);
    assert.equal(fs.readFileSync(target, 'utf8'), 'content of scripts/launcher_gen/llama_hub.py\n');
    assert.ok(forced.backupDir);
    const backed = path.join(forced.backupDir, 'llama_hub.py');
    assert.equal(fs.readFileSync(backed, 'utf8'), '# my local tweak\n', 'modified version is backed up first');
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('an upgrade of the vendored payload updates untouched files without calling them conflicts', () => {
  const f = fixture();
  try {
    installPayload({ launcherRoot: f.launcherRoot, skillRoot: f.skill, apply: true });
    fs.writeFileSync(path.join(f.skill, 'scripts/launcher_gen/llama_hub.py'), 'new hub\n');
    const plan = planPayloadInstall({ launcherRoot: f.launcherRoot, skillRoot: f.skill });
    assert.equal(plan.conflicts.length, 0);
    assert.equal(plan.changes.length, 1);
    assert.equal(plan.changes[0].name, 'llama_hub.py');
    assert.equal(plan.changes[0].action, 'update');

    const upgraded = installPayload({ launcherRoot: f.launcherRoot, skillRoot: f.skill, apply: true });
    assert.equal(upgraded.ok, true);
    assert.equal(fs.readFileSync(path.join(f.launcherDir, 'llama_hub.py'), 'utf8'), 'new hub\n');
    assert.ok(fs.existsSync(path.join(upgraded.backupDir, 'llama_hub.py')));
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('a corrupt .payload.json is reported and cannot authorize overwriting edits', () => {
  const f = fixture();
  try {
    installPayload({ launcherRoot: f.launcherRoot, skillRoot: f.skill, apply: true });
    fs.writeFileSync(path.join(f.launcherDir, PAYLOAD_RECORD), '{not json');
    fs.writeFileSync(path.join(f.launcherDir, 'llama_hub.py'), 'edited\n');
    const plan = planPayloadInstall({ launcherRoot: f.launcherRoot, skillRoot: f.skill });
    assert.equal(plan.ok, true);
    assert.equal(plan.recordCorrupt, true);
    assert.equal(plan.conflicts[0].name, 'llama_hub.py');
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('a missing source file fails the plan instead of installing a partial payload', () => {
  const f = fixture();
  try {
    fs.rmSync(path.join(f.skill, 'scripts/launcher_gen/update_launchers.py'));
    const plan = planPayloadInstall({ launcherRoot: f.launcherRoot, skillRoot: f.skill });
    assert.equal(plan.ok, false);
    assert.equal(plan.code, 'payload_source_missing');
    assert.match(plan.error, /update_launchers\.py/);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

const FULL_HUB_HELP = 'usage: llama-hub [-h] [--params-preview] [--json] '
  + '[--param-plan DIR KEY VALUE | --param-plan-unset DIR KEY | --param-set DIR KEY VALUE | '
  + '--param-unset DIR KEY | --param-restore BACKUP] [--yes] [--expected-sha SHA256] [--backup-sha SHA256]';
const FULL_UPDATER_HELP = 'options:\n  --accept-new\n  --router-params\n  --router-plan\n  --router-set\n  --paths\n';

test('the contract probe recognizes the current public payload', async () => {
  const f = fixture();
  try {
    installPayload({ launcherRoot: f.launcherRoot, skillRoot: f.skill, apply: true });
    const calls = [];
    const contract = await probeLauncherContract({
      launcherRoot: f.launcherRoot,
      run: async (command, args) => {
        calls.push(args);
        if (args[0].endsWith('llama_hub.py')) return { status: 0, stdout: FULL_HUB_HELP, stderr: '' };
        return { status: 0, stdout: FULL_UPDATER_HELP, stderr: '' };
      },
    });
    assert.equal(contract.ok, true);
    assert.equal(contract.compatible, true);
    assert.equal(contract.old, false);
    assert.deepEqual(contract.missing, []);
    assert.equal(contract.capabilities.paramRestore, true);
    assert.equal(contract.capabilities.acceptNew, true);
    assert.equal(contract.capabilities.routerParams, true);
    assert.equal(calls.length, 2);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('an old payload is flagged incompatible with the missing flags', async () => {
  const f = fixture();
  try {
    installPayload({ launcherRoot: f.launcherRoot, skillRoot: f.skill, apply: true });
    const contract = await probeLauncherContract({
      launcherRoot: f.launcherRoot,
      run: async (command, args) => {
        if (args[0].endsWith('llama_hub.py')) {
          return { status: 0, stdout: 'usage: llama-hub [--params-preview] [--json] [--param-plan] [--param-set]', stderr: '' };
        }
        return { status: 0, stdout: 'options:\n  --accept-new\n', stderr: '' };
      },
    });
    assert.equal(contract.old, true);
    assert.equal(contract.compatible, false);
    assert.deepEqual(contract.missing, ['expectedSha', 'paramRestore', 'backupSha']);
    assert.match(contract.hint, /--param-restore/);
    assert.equal(contract.routerKnobs, false);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('a payload without llama_hub.py reports payload_missing', async () => {
  const f = fixture();
  try {
    const contract = await probeLauncherContract({ launcherRoot: f.launcherRoot, run: async () => ({ status: 0, stdout: '', stderr: '' }) });
    assert.equal(contract.ok, false);
    assert.equal(contract.code, 'payload_missing');
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('skill version parses the SKILL.md header and tolerates a missing file', () => {
  const f = fixture();
  try {
    assert.equal(readSkillVersion(f.skill), 'v3.17.3');
    assert.equal(readSkillVersion(path.join(f.root, 'nope')), null);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});
