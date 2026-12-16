import test from 'node:test';
import assert from 'node:assert/strict';
import { parseYamlLite, YamlLiteError } from './yaml-lite.js';

test('parses a profile insert block the way DSH writes it', () => {
  const text = [
    '- insert:',
    '    - id: local-llm-shim',
    "      name: '@kan-h/dsh-local-llm-shim'",
    '      config: {}',
    '    - id: llamacpp',
    "      name: '@kan-h/dsh-llamacpp'",
    '      config: {}',
    '',
  ].join('\n');
  assert.deepEqual(parseYamlLite(text), [{
    insert: [
      { id: 'local-llm-shim', name: '@kan-h/dsh-local-llm-shim', config: {} },
      { id: 'llamacpp', name: '@kan-h/dsh-llamacpp', config: {} },
    ],
  }]);
});

test('parses direct patch entries, flow configs, comments and scalars', () => {
  const text = `# top comment
- id: deepseek-account
  config:
    platformOrigin: "http://127.0.0.1:1234"   # inline comment
    allowLoopbackHttp: true
    retries: 3
    ratio: 0.5
    nothing: null
- id: ui-settings-account
  config: { step: done, mode: 'fast', list: [1, 2, "three"] }
- insert:
  - id: x
    name: pkg-x
`;
  const parsed = parseYamlLite(text);
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].id, 'deepseek-account');
  assert.equal(parsed[0].config.platformOrigin, 'http://127.0.0.1:1234');
  assert.equal(parsed[0].config.allowLoopbackHttp, true);
  assert.equal(parsed[0].config.retries, 3);
  assert.equal(parsed[0].config.ratio, 0.5);
  assert.equal(parsed[0].config.nothing, null);
  assert.deepEqual(parsed[1].config, { step: 'done', mode: 'fast', list: [1, 2, 'three'] });
  assert.deepEqual(parsed[2].insert, [{ id: 'x', name: 'pkg-x' }]);
});

test('keeps !!js values as text instead of evaluating them', () => {
  const parsed = parseYamlLite('- id: addon\n  disabled: !!js "false"\n');
  assert.equal(parsed[0].disabled, '!!js "false"');
});

test('handles document markers, empty input and block scalars', () => {
  assert.equal(parseYamlLite(''), null);
  assert.equal(parseYamlLite('# only a comment\n\n'), null);
  assert.deepEqual(parseYamlLite('---\n- a\n- b\n...\n'), ['a', 'b']);
  const block = parseYamlLite('- id: x\n  config:\n    text: |\n      line one\n      line two\n');
  assert.deepEqual(block[0].config.text, 'line one\nline two\n');
});

test('maps without spaces after the colon stay scalar (URLs are not keys)', () => {
  const parsed = parseYamlLite('- id: x\n  config:\n    url: http://127.0.0.1:8080/v1\n');
  assert.equal(parsed[0].config.url, 'http://127.0.0.1:8080/v1');
});

test('tabs in indentation, duplicate keys and broken flow values are refused with a line', () => {
  assert.throws(() => parseYamlLite('- id: x\n\tconfig: {}\n'), (error) => error instanceof YamlLiteError && /制表符/.test(error.message));
  assert.throws(() => parseYamlLite('- id: x\n  id: y\n'), /映射键重复：id/);
  assert.throws(() => parseYamlLite('- id: x\n  config: {a: 1\n'), /flow/);
  assert.throws(() => parseYamlLite('- id: x\n  name: "unterminated\n'), /未闭合/);
  assert.throws(() => parseYamlLite('- id: x\n  config: {a: 1}\n    bad: indent\n'), /缩进不一致|无法归属/);
});

test('anchors and aliases are rejected instead of being silently misread', () => {
  assert.throws(() => parseYamlLite('- id: &anchor x\n'), /锚点|别名/);
});
