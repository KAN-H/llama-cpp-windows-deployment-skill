import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { importModel, inspectModelDir, planModelImport, scanModels } from './models.js';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-models-'));
}

function touch(dir, name, bytes = 10) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), Buffer.alloc(bytes));
}

test('a complete sharded model with mmproj and draft is healthy', () => {
  const root = tempDir();
  try {
    const dir = path.join(root, 'qwen-model');
    touch(dir, 'qwen-00001-of-00002.gguf', 100);
    touch(dir, 'qwen-00002-of-00002.gguf', 100);
    touch(dir, 'mmproj-f16.gguf', 10);
    touch(dir, 'mtp-qwen.gguf', 10);
    const model = inspectModelDir(dir);
    assert.equal(model.ok, true);
    assert.equal(model.sharded, true);
    assert.equal(model.mmproj, true);
    assert.equal(model.draft, true);
    assert.deepEqual(model.shards, [{ prefix: 'qwen', total: 2, present: 2 }]);
    assert.deepEqual(model.issues, []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a missing shard is reported with the exact filenames', () => {
  const root = tempDir();
  try {
    const dir = path.join(root, 'qwen-model');
    touch(dir, 'qwen-00001-of-00003.gguf');
    touch(dir, 'qwen-00003-of-00003.gguf');
    const model = inspectModelDir(dir);
    assert.equal(model.ok, false);
    assert.equal(model.issues[0].code, 'missing_shard');
    assert.deepEqual(model.issues[0].missing, ['qwen-00002-of-00003.gguf']);
    assert.match(model.issues[0].hint, /同一个目录/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('empty files and non-ASCII paths are flagged', () => {
  const root = tempDir();
  try {
    const dir = path.join(root, '模型目录');
    touch(dir, 'model.gguf', 0);
    const model = inspectModelDir(dir);
    const codes = model.issues.map((item) => item.code);
    assert.ok(codes.includes('empty_file'), JSON.stringify(codes));
    assert.ok(codes.includes('non_ascii_path'), JSON.stringify(codes));
    const nonAscii = model.issues.find((item) => item.code === 'non_ascii_path');
    assert.equal(nonAscii.severity, 'warning');
    assert.match(nonAscii.hint, /英文/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('an empty directory says it has no gguf files', () => {
  const root = tempDir();
  try {
    const model = inspectModelDir(root);
    assert.equal(model.ok, false);
    assert.equal(model.issues[0].code, 'no_gguf');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('scanModels lists model directories and ignores non-model ones', () => {
  const root = tempDir();
  try {
    touch(path.join(root, 'Good-One'), 'a.gguf');
    fs.mkdirSync(path.join(root, 'empty'));
    const scan = scanModels({ chatDir: root });
    assert.equal(scan.ok, true);
    assert.equal(scan.models.length, 1);
    assert.equal(scan.models[0].name, 'Good-One');

    const missing = scanModels({ chatDir: path.join(root, 'nope') });
    assert.equal(missing.ok, true);
    assert.equal(missing.exists, false);
    assert.deepEqual(missing.models, []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('importing a single gguf copies it into a directory named after the file', () => {
  const root = tempDir();
  try {
    const source = path.join(root, 'incoming', 'tiny-model.gguf');
    touch(path.dirname(source), 'tiny-model.gguf', 64);
    const chatDir = path.join(root, 'models');
    const result = importModel({ source, chatDir });
    assert.equal(result.ok, true);
    assert.equal(result.modelName, 'tiny-model');
    assert.equal(result.destDir, path.join(chatDir, 'tiny-model'));
    assert.deepEqual(result.copied, ['tiny-model.gguf']);
    assert.ok(fs.existsSync(path.join(chatDir, 'tiny-model', 'tiny-model.gguf')));
    assert.ok(fs.existsSync(source), 'the source is copied, never moved');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('importing from a model directory brings shards, mmproj and draft together', () => {
  const root = tempDir();
  try {
    const sourceDir = path.join(root, 'incoming', 'Qwen-Test');
    touch(sourceDir, 'Qwen-00001-of-00002.gguf');
    touch(sourceDir, 'Qwen-00002-of-00002.gguf');
    touch(sourceDir, 'mmproj-f16.gguf');
    touch(sourceDir, 'mtp-draft.gguf');
    const chatDir = path.join(root, 'models');
    const result = importModel({ source: sourceDir, chatDir });
    assert.equal(result.ok, true);
    assert.equal(result.modelName, 'Qwen-Test');
    assert.equal(result.copied.length, 4);
    assert.equal(result.model.sharded, true);
    assert.equal(result.model.mmproj, true);
    assert.equal(result.model.draft, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a shard file path resolves its sibling directory so missing parts are caught', () => {
  const root = tempDir();
  try {
    const sourceDir = path.join(root, 'incoming', 'Qwen-Test');
    touch(sourceDir, 'Qwen-00001-of-00002.gguf');
    const result = planModelImport({ source: path.join(sourceDir, 'Qwen-00001-of-00002.gguf'), chatDir: path.join(root, 'models') });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'missing_shard');
    assert.deepEqual(result.issues[0].missing, ['Qwen-00002-of-00002.gguf']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('importing into an existing model name is refused instead of merging', () => {
  const root = tempDir();
  try {
    const source = path.join(root, 'incoming', 'dup.gguf');
    touch(path.dirname(source), 'dup.gguf');
    const chatDir = path.join(root, 'models');
    touch(path.join(chatDir, 'dup'), 'dup.gguf');
    const result = importModel({ source, chatDir });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'model_exists');
    assert.match(result.hint, /移除旧目录/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a non-ASCII destination is warned about and a missing source is a clean error', () => {
  const root = tempDir();
  try {
    const source = path.join(root, 'incoming', 'm.gguf');
    touch(path.dirname(source), 'm.gguf');
    const plan = planModelImport({ source, chatDir: path.join(root, '中文目录') });
    assert.equal(plan.ok, true);
    assert.equal(plan.warnings[0].code, 'non_ascii_path');

    const missing = planModelImport({ source: path.join(root, 'nope.gguf'), chatDir: root });
    assert.equal(missing.ok, false);
    assert.equal(missing.code, 'source_missing');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
