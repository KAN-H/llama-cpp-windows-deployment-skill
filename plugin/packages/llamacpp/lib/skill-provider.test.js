import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply } from '../index.js';
import {
  BUNDLED_SKILL_DIR,
  BUNDLED_SKILL_FILE,
  createBundledSkillProvider,
  parseSkillFrontmatter,
  SKILL_PROVIDER_NAME,
  SKILL_RANK,
} from './skill-provider.js';

test('frontmatter is parsed and stripped from the body', () => {
  const parsed = parseSkillFrontmatter([
    '---',
    'name: demo-skill',
    "description: 'first line: with colon'",
    'user-invocable: true',
    '---',
    '',
    '# Demo',
    'body text',
  ].join('\n'));
  assert.equal(parsed.meta.name, 'demo-skill');
  assert.equal(parsed.meta.description, 'first line: with colon');
  assert.equal(parsed.meta['user-invocable'], 'true');
  assert.equal(parsed.body, '# Demo\nbody text');

  const plain = parseSkillFrontmatter('# no frontmatter');
  assert.deepEqual(plain.meta, {});
  assert.equal(plain.body, '# no frontmatter');
});

test('the shipped SKILL.md becomes one bundled candidate with the skill directory as resource base', async () => {
  const { provider, skillDir, skillFile } = createBundledSkillProvider();
  assert.equal(skillDir, BUNDLED_SKILL_DIR);
  assert.equal(skillFile, BUNDLED_SKILL_FILE);
  assert.equal(provider.name, SKILL_PROVIDER_NAME);

  const candidates = await provider.list();
  assert.equal(candidates.length, 1);
  const candidate = candidates[0];
  assert.equal(candidate.name, 'llama-cpp-windows-deployment');
  assert.match(candidate.description, /llama\.cpp/i);
  assert.equal(candidate.provider, 'llamacpp');
  assert.equal(candidate.source, 'bundled');
  assert.equal(candidate.rank, SKILL_RANK);
  assert.deepEqual(candidate.invocation, { modelInvocable: true, userInvocable: true });
  assert.deepEqual(candidate.resourceBase, { kind: 'directory', path: BUNDLED_SKILL_DIR });
  assert.ok(fs.existsSync(path.join(candidate.resourceBase.path, 'references', 'INDEX.md')));

  const definition = await provider.get(candidate);
  assert.equal(definition.name, 'llama-cpp-windows-deployment');
  assert.equal(definition.provider, 'llamacpp');
  assert.equal(definition.source, 'bundled');
  assert.deepEqual(definition.resourceBase, candidate.resourceBase);
  assert.equal(definition.content.includes('\nname: llama-cpp-windows-deployment'), false, 'frontmatter must be stripped');
  assert.ok(definition.content.startsWith('# llama.cpp'), 'body starts after the frontmatter');
  assert.match(definition.content, /references\/INDEX\.md/);

  assert.equal(await provider.get({ name: 'other-skill' }), undefined);
  assert.equal(await provider.get(null), undefined);
});

test('a missing payload degrades to an empty catalog and undefined loads', async () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-empty-skill-'));
  try {
    const { provider } = createBundledSkillProvider({ skillDir: empty });
    assert.deepEqual(await provider.list(), []);
    assert.equal(await provider.get({ name: 'llama-cpp-windows-deployment' }), undefined);
  } finally {
    fs.rmSync(empty, { recursive: true, force: true });
  }
});

test('the plugin registers the skill provider on ctx.skills and disposes it on unload', async () => {
  const registered = [];
  const disposers = [];
  const effects = [];
  const services = new Map();
  services.set('skills', {
    registerProvider(factory) {
      registered.push(factory);
      return () => { disposers.push(true); };
    },
  });
  const ctx = {
    tools: { register() {} },
    get(name) { return services.get(name); },
    inject(deps, run) {
      if (deps.every((dep) => services.has(dep))) run(ctx);
    },
    effect(setup, label) {
      effects.push({ label, dispose: setup() });
    },
  };
  apply(ctx, {});
  assert.equal(registered.length, 1);
  const provider = registered[0]();
  assert.equal(provider.name, 'llamacpp');
  const listed = await provider.list();
  assert.equal(listed[0].name, 'llama-cpp-windows-deployment');
  const skillEffect = effects.find((effect) => String(effect.label).includes('skill'));
  assert.ok(skillEffect, 'skill registration must be cleaned up through ctx.effect');
  skillEffect.dispose();
  assert.deepEqual(disposers, [true]);
});

test('a host without a skills service never throws during apply', () => {
  const ctx = {
    tools: { register() {} },
    get() { return undefined; },
    inject(deps, run) {
      if (deps.every((dep) => false)) run(ctx);
    },
    effect() {},
  };
  assert.doesNotThrow(() => apply(ctx, {}));
});
