import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readFreshness } from './readers.js';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-readers-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const launcherDir = path.join(root, 'launcher');
  const backupDir = path.join(launcherDir, 'backup');
  fs.mkdirSync(backupDir, { recursive: true });
  const ini = path.join(root, 'models', 'models-config.ini');
  fs.mkdirSync(path.dirname(ini), { recursive: true });
  fs.writeFileSync(ini, '[*]\n');
  const overrides = path.join(launcherDir, 'preset-overrides.json');
  const writeOverrides = (body) => fs.writeFileSync(overrides, JSON.stringify({ ini_path: ini, ...body }));
  writeOverrides({ models: {} });
  const sha = () => crypto.createHash('sha256').update(fs.readFileSync(overrides)).digest('hex');
  return { backupDir, ini, overrides, writeOverrides, sha, cfg: { launcherRoot: root } };
}

test('freshness trusts the last-apply stamp content hash over mtimes', (t) => {
  const f = fixture(t);
  // An apply can rewrite overrides after the ini, leaving overrides newer on disk.
  const future = new Date(Date.now() + 5000);
  fs.utimesSync(f.overrides, future, future);
  fs.writeFileSync(path.join(f.backupDir, '.last-apply.json'), JSON.stringify({
    at: new Date().toISOString(), overridesSha256: f.sha(), iniPath: f.ini,
  }));
  const applied = readFreshness(f.cfg);
  assert.equal(applied.stale, false);
  assert.equal(applied.staleBy, 'content');

  f.writeOverrides({ models: {}, tweak: 1 });
  const edited = readFreshness(f.cfg);
  assert.equal(edited.stale, true);
  assert.equal(edited.staleBy, 'content');
});

test('freshness falls back to mtime when no apply stamp exists', (t) => {
  const f = fixture(t);
  const past = new Date(Date.now() - 5000);
  fs.utimesSync(f.overrides, past, past);
  const fresh = readFreshness(f.cfg);
  assert.equal(fresh.stale, false);
  assert.equal(fresh.staleBy, 'mtime');

  const future = new Date(Date.now() + 5000);
  fs.utimesSync(f.overrides, future, future);
  const stale = readFreshness(f.cfg);
  assert.equal(stale.stale, true);
  assert.equal(stale.staleBy, 'mtime');
});
