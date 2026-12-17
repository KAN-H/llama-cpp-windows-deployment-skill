import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { L, currentLang, localizeDeep, runWithLang } from './msg.js';
import { createCore } from '../core/core.js';
import { startStandalone } from '../core/adapters/standalone.js';
import { createJobStore } from '../core/jobs/store.js';
import { createJobRunner } from '../core/jobs/runner.js';
import { scanLiterals, hasCjk, decodeJsString } from '../../../tools/extract-i18n.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const CATALOG = JSON.parse(fs.readFileSync(path.join(HERE, 'server-en.json'), 'utf8'));

/** Module-level label tables are data (evaluated at import) and localized on use. */
const DATA_CONSTS = [
  'MENU_MAP', 'FLAG_MAP', 'CAPABILITY_NOTES', 'BOUNDARIES',
  'TARGET_META', 'READ_ACTIONS', 'WRITE_ACTIONS', 'PORT_META',
];

function serverFiles() {
  const files = [];
  for (const dir of ['lib', 'core']) {
    (function walk(current) {
      for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.js') && !entry.name.endsWith('.test.js')) files.push(full);
      }
    })(path.join(ROOT, dir));
  }
  return files.sort();
}

function exportedDataSpans(src) {
  const spans = [];
  const re = /^(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*[\[{]/gm;
  let match;
  while ((match = re.exec(src))) {
    if (!DATA_CONSTS.includes(match[1])) continue;
    let i = match.index + match[0].length - 1;
    let depth = 0;
    while (i < src.length) {
      const c = src[i];
      if (c === "'" || c === '"') {
        const quote = c; i += 1;
        while (i < src.length) { if (src[i] === '\\') { i += 2; continue; } if (src[i] === quote) break; i += 1; }
      } else if (c === '`') {
        i += 1;
        while (i < src.length) { if (src[i] === '\\') { i += 2; continue; } if (src[i] === '`') break; i += 1; }
      } else if (c === '/' && src[i + 1] === '/') {
        while (i < src.length && src[i] !== '\n') i += 1;
        continue;
      } else if (c === '{' || c === '[' || c === '(') depth += 1;
      else if (c === '}' || c === ']' || c === ')') { depth -= 1; if (depth === 0) { i += 1; break; } }
      i += 1;
    }
    spans.push([match.index, i]);
  }
  return spans;
}

test('every server-side CJK string literal goes through L() or is a label table', () => {
  const problems = [];
  for (const file of serverFiles()) {
    const src = fs.readFileSync(file, 'utf8');
    const spans = exportedDataSpans(src);
    const rel = path.relative(ROOT, file).replace(/\\/g, '/');
    for (const lit of scanLiterals(src)) {
      if (lit.type === 'regex') continue;
      const raw = lit.type === 'template' ? lit.raw : decodeJsString(lit.raw);
      if (!hasCjk(raw)) continue;
      if (spans.some(([a, b]) => lit.start >= a && lit.end <= b)) continue;
      if (lit.type === 'template') { problems.push(`${rel}:${lit.line} template literal still holds CJK`); continue; }
      const before = src.slice(Math.max(0, lit.start - 4), lit.start);
      if (!/\bL\(\s*$/.test(before)) problems.push(`${rel}:${lit.line} CJK string not wrapped in L(): ${raw.slice(0, 40)}`);
    }
  }
  assert.deepEqual(problems, []);
});

test('every CJK source message has an English entry and no English entry contains CJK', () => {
  for (const [key, value] of Object.entries(CATALOG)) {
    assert.equal(typeof value, 'string', `${key.slice(0, 30)}: not a string`);
    assert.ok(value.trim().length > 0, `${key.slice(0, 30)}: empty translation`);
    assert.equal(hasCjk(value), false, `${key.slice(0, 30)}: English still contains CJK: ${value}`);
  }
  const found = new Set();
  for (const file of serverFiles()) {
    const src = fs.readFileSync(file, 'utf8');
    for (const lit of scanLiterals(src)) {
      if (lit.type !== 'string') continue;
      const value = decodeJsString(lit.raw);
      if (hasCjk(value)) found.add(value);
    }
  }
  const missing = [...found].filter((key) => !(key in CATALOG));
  assert.deepEqual(missing.map((key) => key.slice(0, 60)), []);
});

test('L() localizes strings and placeholders only inside runWithLang("en")', () => {
  assert.equal(currentLang(), 'zh');
  assert.equal(L('缺少 value'), '缺少 value');
  assert.equal(L('找不到作业：{0}', ['abc']), '找不到作业：abc');

  const en = runWithLang('en', () => ({
    plain: L('缺少 value'),
    template: L('找不到作业：{0}', ['abc']),
    unknown: L('no translation needed'),
    nested: localizeDeep({ list: [{ title: L('环境诊断') }, 'plain'] }),
  }));
  assert.equal(en.plain, 'Missing value');
  assert.equal(en.template, 'Job not found: abc');
  assert.equal(en.unknown, 'no translation needed');
  assert.equal(en.nested.list[0].title, 'Environment diagnostics');
  assert.equal(en.nested.list[1], 'plain');
  assert.equal(currentLang(), 'zh');

  // The catalog accepts a query-string language too (normalizeLang covers en-US).
  assert.equal(runWithLang('en-US', () => L('缺少 value')), 'Missing value');
});

test('capabilities tables are localized per request language', async () => {
  const probe = async () => ({ generatedAt: 'T', ports: [], warnings: [] });
  const core = createCore({ config: {}, services: { probe } });
  const zh = await core.handlers.getStatus();
  assert.match(JSON.stringify(zh.status.capabilities), /环境诊断/);

  const en = await runWithLang('en', () => core.handlers.getStatus());
  const enJson = JSON.stringify(en.status.capabilities);
  assert.equal(hasCjk(enJson), false, 'English capabilities still contain CJK');
  assert.match(enJson, /Environment diagnostics/);
  assert.match(enJson, /Router multi-model entry point \(recommended\)/);
  // The cache is keyed by language: an English status never leaks into Chinese.
  const zhAgain = await core.handlers.getStatus();
  assert.match(JSON.stringify(zhAgain.status.capabilities), /环境诊断/);
});

test('job handlers run in the language of the request that submitted them', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-i18n-jobs-'));
  try {
    const store = createJobStore({ dir });
    const runner = createJobRunner({
      store,
      handlers: {
        demo: async ({ log }) => {
          log(L('下载中断：{0}', ['boom']));
          return { message: L('安装已取消') };
        },
      },
    });
    // Submit inside an English request scope, then await outside of it.
    const job = runWithLang('en', () => runner.submit('demo'));
    await runner.wait(job.id);
    const done = runner.get(job.id);
    assert.equal(done.state, 'succeeded');
    assert.equal(done.result.message, 'Installation cancelled');
    assert.match(runner.readLog(job.id).lines.join('\n'), /Download interrupted: boom/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the HTTP boundary picks the language from x-llamacpp-lang (and ?lang=)', async () => {
  const core = createCore({ config: {}, services: {} });
  const server = await startStandalone({ core, token: 'test-token', port: 0 });
  try {
    const get = (lang) => fetch(`${server.base}/api/dsh-llamacpp/inventory?token=test-token`, {
      headers: lang ? { 'x-llamacpp-lang': lang } : {},
    }).then((res) => res.json());

    const zh = await get('');
    assert.match(zh.error, /未配置 launcherRoot/);

    const en = await get('en');
    assert.match(en.error, /is not configured/);
    assert.equal(hasCjk(en.error), false);

    const query = await fetch(`${server.base}/api/dsh-llamacpp/inventory?token=test-token&lang=en`).then((res) => res.json());
    assert.match(query.error, /is not configured/);
  } finally {
    await server.close();
  }
});
