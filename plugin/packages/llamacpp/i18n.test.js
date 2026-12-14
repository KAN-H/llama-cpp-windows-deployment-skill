import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCore } from './core/core.js';
import { statusFor } from './core/routes/dispatch.js';
import { pickMethodSpec, resolveRouteGroup } from './core/routes/match.js';
import { ROUTE_SPECS } from './core/routes/registry.js';
import { normalizeLang, readLocale, SUPPORTED_LANGS } from './lib/i18n.js';
import { findBareCjk, hasCjk } from '../../tools/extract-i18n.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.join(HERE, rel), 'utf8');
const zh = JSON.parse(read('clients/panel/locales/zh.json'));
const en = JSON.parse(read('clients/panel/locales/en.json'));
const clientSource = read('client.js');

/** The same check the extractor uses: CJK outside comments is a bare literal. */
function bareCjkCheck(source) {
  return findBareCjk(source);
}

test('the panel bundle has no bare CJK literal outside comments', () => {
  const bare = bareCjkCheck(clientSource);
  assert.deepEqual(
    bare.map((lit) => `${lit.type}@${lit.line}:${lit.raw.slice(0, 40)}`),
    [],
    'client.js still contains untranslated CJK literals',
  );
});

test('the scan fails when a bare CJK literal is deliberately inserted', () => {
  const anchor = "exports.name = 'llamacpp-panel';";
  assert.ok(clientSource.includes(anchor), 'anchor missing; update the tamper test');
  const tampered = clientSource.replace(anchor, "exports.name = '本地模型';");
  const bare = bareCjkCheck(tampered);
  assert.equal(bare.length, 1);
  assert.equal(bare[0].type, 'string');
  assert.equal(bare[0].raw, '本地模型');
});

test('zh.json and en.json carry the same stable keys, all of them used by client.js', () => {
  const zhKeys = Object.keys(zh);
  const enKeys = Object.keys(en);
  assert.ok(zhKeys.length > 600, `expected the full panel dictionary, got ${zhKeys.length}`);
  assert.deepEqual(enKeys, zhKeys, 'zh/en key sets and order must match');
  for (const key of zhKeys) {
    assert.match(key, /^k\d{3}$/);
    assert.equal(typeof zh[key], 'string');
    assert.equal(typeof en[key], 'string');
    assert.ok(zh[key].length > 0, `${key}: empty zh text`);
    assert.ok(en[key].length > 0, `${key}: empty en text`);
    assert.equal(hasCjk(en[key]), false, `${key}: English text still contains CJK`);
  }
  const used = new Set([...clientSource.matchAll(/t\('(k\d{3})'/g)].map((match) => match[1]));
  const unused = zhKeys.filter((key) => !used.has(key));
  const missing = [...used].filter((key) => !(key in zh));
  assert.deepEqual(unused, [], 'dictionary has keys no code references');
  assert.deepEqual(missing, [], 'client references keys missing from zh.json');
});

test('the dictionary route serves zh and en through the shared route matcher', async () => {
  const group = resolveRouteGroup(ROUTE_SPECS, '/api/dsh-llamacpp/setup/i18n/zh');
  assert.ok(group, 'i18n route is not matched');
  assert.equal(group.params.lang, 'zh');
  const spec = pickMethodSpec(group.candidates, 'GET');
  assert.equal(spec.id, 'i18n');
  assert.equal(spec.guard, 'read');

  const core = createCore({ config: { launcherRoot: '' } });
  const zhResult = await core.handlers.getI18n({ params: { lang: 'zh' } });
  assert.equal(zhResult.ok, true);
  assert.equal(zhResult.lang, 'zh');
  assert.equal(zhResult.strings.k001, zh.k001);
  assert.equal(zhResult.count, Object.keys(zh).length);

  const enResult = await core.handlers.getI18n({ params: { lang: 'en-US' } });
  assert.equal(enResult.ok, true);
  assert.equal(enResult.lang, 'en');
  assert.equal(enResult.strings.k001, en.k001);
});

test('an unsupported language is a 404, not a panel crash', async () => {
  const core = createCore({ config: { launcherRoot: '' } });
  const result = await core.handlers.getI18n({ params: { lang: 'fr' } });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'not_found');
  assert.equal(statusFor({ id: 'i18n', guard: 'read' }, result), 404);
  assert.equal(normalizeLang('zh-CN'), 'zh');
  assert.equal(normalizeLang('en_US'), 'en');
  assert.equal(normalizeLang('fr'), '');
  assert.deepEqual(SUPPORTED_LANGS, ['zh', 'en']);
  assert.equal(readLocale('de').ok, false);
});
