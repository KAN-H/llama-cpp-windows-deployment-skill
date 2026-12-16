import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appendProfilePatch, planProfileAppend, renderInsertBlock } from './profile.js';
import { parseYamlLite } from './yaml-lite.js';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-profile-'));
}

function profileFixture(text, manifest) {
  const dir = tempDir();
  const patchPath = path.join(dir, 'cordis.patch.yml');
  if (text !== null) fs.writeFileSync(patchPath, text);
  if (manifest !== undefined) fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(manifest));
  return { dir, patchPath };
}

const EXISTING = '- id: deepseek-account\n  config:\n    allowLoopbackHttp: true\n';

test('the rendered insert block parses back into the two plugin rows', () => {
  const block = renderInsertBlock();
  const parsed = parseYamlLite(block);
  assert.deepEqual(parsed, [{
    insert: [
      { id: 'local-llm-shim', name: '@kan-h/dsh-local-llm-shim', config: {} },
      { id: 'llamacpp', name: '@kan-h/dsh-llamacpp', config: {} },
    ],
  }]);
  assert.throws(() => renderInsertBlock([{ id: 'bad id', name: 'x' }]), /非法行 id/);
  assert.throws(() => renderInsertBlock([{ id: 'ok', name: 'bad name; rm' }]), /非法插件名/);
});

test('dry-run of appending to an existing profile shows a diff and changes nothing', () => {
  const f = profileFixture(EXISTING);
  try {
    const plan = planProfileAppend({ profilePath: f.patchPath });
    assert.equal(plan.ok, true);
    assert.equal(plan.existed, true);
    assert.equal(plan.changed, true);
    assert.ok(plan.diff.some((line) => line.op === ' ' && line.text === '- id: deepseek-account'));
    assert.ok(plan.diff.some((line) => line.op === '+' && line.text === '- insert:'));
    assert.match(plan.preview, /- insert:\n {4}- id: local-llm-shim/);
    assert.equal(fs.readFileSync(f.patchPath, 'utf8'), EXISTING);

    const dry = appendProfilePatch({ profilePath: f.patchPath });
    assert.equal(dry.dryRun, true);
    assert.equal(dry.applied, false);
    assert.equal(fs.readFileSync(f.patchPath, 'utf8'), EXISTING);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test('apply appends the block verbatim after existing bytes, with a backup', () => {
  const f = profileFixture(EXISTING);
  try {
    const result = appendProfilePatch({ profilePath: f.patchPath, apply: true, now: () => new Date(2026, 11, 14, 21, 30, 5) });
    assert.equal(result.ok, true);
    assert.equal(result.applied, true);
    assert.equal(result.changed, true);
    const after = fs.readFileSync(f.patchPath, 'utf8');
    assert.ok(after.startsWith(EXISTING), 'existing bytes must be preserved');
    const parsed = parseYamlLite(after);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[1].insert.length, 2);
    assert.ok(result.backup && fs.existsSync(result.backup));
    assert.equal(fs.readFileSync(result.backup, 'utf8'), EXISTING);
    assert.match(path.basename(result.backup), /^cordis\.patch\.yml\.bak-20261214-213005$/);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test('apply creates the file when the profile has no cordis.patch.yml yet', () => {
  const f = profileFixture(null);
  try {
    const result = appendProfilePatch({ profilePath: f.patchPath, apply: true });
    assert.equal(result.ok, true);
    assert.equal(result.applied, true);
    assert.equal(result.backup, null);
    assert.equal(parseYamlLite(fs.readFileSync(f.patchPath, 'utf8')).length, 1);
    assert.equal(fs.readdirSync(f.dir).includes('.backups'), false);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test('appending a missing trailing newline is handled without gluing lines', () => {
  const f = profileFixture('- id: a');
  try {
    const plan = planProfileAppend({ profilePath: f.patchPath });
    assert.equal(plan.ok, true);
    assert.match(plan.preview, /^- id: a\n- insert:/);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test('an existing loader row id or package name aborts and leaves bytes untouched', () => {
  for (const existing of [
    '- id: llamacpp\n  config: {}\n',
    '- insert:\n    - id: something\n      name: "@kan-h/dsh-llamacpp"\n      config: {}\n',
    '- id: x\n  insert:\n    - id: local-llm-shim\n      name: other\n',
  ]) {
    const f = profileFixture(existing);
    try {
      const result = appendProfilePatch({ profilePath: f.patchPath, apply: true });
      assert.equal(result.ok, false, existing);
      assert.equal(result.code, 'profile_conflict');
      assert.ok(result.conflicts.length >= 1);
      assert.equal(fs.readFileSync(f.patchPath, 'utf8'), existing);
    } finally {
      fs.rmSync(f.dir, { recursive: true, force: true });
    }
  }
});

test('a profile manifest that already depends on a same-named bundle is a conflict', () => {
  const f = profileFixture(EXISTING, { dependencies: { '@kan-h/dsh-llamacpp': '0.1.0' } });
  try {
    const plan = planProfileAppend({ profilePath: f.patchPath });
    assert.equal(plan.ok, false);
    assert.equal(plan.code, 'profile_conflict');
    assert.ok(plan.conflicts.some((item) => item.type === 'bundle' && item.value === '@kan-h/dsh-llamacpp'));
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test('a manifest depending on the suite bundle is a conflict too', () => {
  const f = profileFixture(EXISTING, { devDependencies: { '@kan-h/dsh-llamacpp-suite': '0.1.0' } });
  try {
    const plan = planProfileAppend({ profilePath: f.patchPath });
    assert.equal(plan.ok, false);
    assert.equal(plan.code, 'profile_conflict');
    assert.ok(plan.conflicts.some((item) => item.value === '@kan-h/dsh-llamacpp-suite'));
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test('unparseable or non-array profile files abort without writing', () => {
  for (const bad of ['- id: x\n\tconfig: {}\n', 'foo: bar\n', '- id: x\n  config: {broken\n']) {
    const f = profileFixture(bad);
    try {
      const result = appendProfilePatch({ profilePath: f.patchPath, apply: true });
      assert.equal(result.ok, false, bad);
      assert.equal(result.code, 'profile_parse_failed');
      assert.equal(fs.readFileSync(f.patchPath, 'utf8'), bad);
    } finally {
      fs.rmSync(f.dir, { recursive: true, force: true });
    }
  }
});

test('a stale expectedSha aborts with profile_changed', () => {
  const f = profileFixture(EXISTING);
  try {
    const plan = planProfileAppend({ profilePath: f.patchPath });
    fs.appendFileSync(f.patchPath, '# edited elsewhere\n');
    const result = appendProfilePatch({ profilePath: f.patchPath, apply: true, expectedSha: plan.beforeSha256 });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'profile_changed');
    assert.match(fs.readFileSync(f.patchPath, 'utf8'), /edited elsewhere/);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test('a post-write verification failure restores the original bytes and reports rollback', () => {
  const f = profileFixture(EXISTING);
  try {
    let calls = 0;
    const flakyParse = (text) => {
      calls += 1;
      if (calls >= 2) throw new Error('simulated parse failure after write');
      return parseYamlLite(text);
    };
    const result = appendProfilePatch({ profilePath: f.patchPath, apply: true, parse: flakyParse });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'profile_verify_failed');
    assert.equal(result.rolledBack, true);
    assert.equal(fs.readFileSync(f.patchPath, 'utf8'), EXISTING);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test('a write failure leaves the original intact', () => {
  const f = profileFixture(EXISTING);
  try {
    const result = appendProfilePatch({
      profilePath: f.patchPath, apply: true,
      writeImpl: () => { throw new Error('disk full'); },
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'profile_write_failed');
    assert.match(result.error, /disk full/);
    assert.equal(fs.readFileSync(f.patchPath, 'utf8'), EXISTING);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test('the appended profile is accepted by the same structural rules DSH applies', () => {
  const f = profileFixture(EXISTING);
  try {
    appendProfilePatch({ profilePath: f.patchPath, apply: true });
    const parsed = parseYamlLite(fs.readFileSync(f.patchPath, 'utf8'));
    assert.ok(Array.isArray(parsed));
    for (const entry of parsed) {
      assert.ok(entry && typeof entry === 'object' && !Array.isArray(entry));
    }
    assert.ok(parsed.some((entry) => Array.isArray(entry.insert)
      && entry.insert.some((row) => row.id === 'llamacpp' && row.name === '@kan-h/dsh-llamacpp')));
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});
