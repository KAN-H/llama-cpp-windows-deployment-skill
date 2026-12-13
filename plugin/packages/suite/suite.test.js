import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');

test('the suite explicitly mounts both dependency plugins', () => {
  const manifest = JSON.parse(read('./package.json'));
  const patch = read(manifest.dsh.bundle.patch);
  assert.match(patch, /^- insert:/m);
  for (const name of ['@kan-h/dsh-llamacpp', '@kan-h/dsh-local-llm-shim']) {
    assert.ok(manifest.dependencies[name], `missing dependency ${name}`);
    assert.ok(patch.includes(`name: '${name}'`), `missing plugin row ${name}`);
  }
});
