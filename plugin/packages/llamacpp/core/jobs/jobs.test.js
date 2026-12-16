import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createJobStore } from './store.js';
import { createJobRunner } from './runner.js';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-jobs-'));
}

function withStore(run) {
  const dir = tempDir();
  try {
    return run(createJobStore({ dir }), dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('a job is persisted as queued before anything runs', () => {
  withStore((store) => {
    const job = store.create('download-llamacpp', { build: 'b10733' });
    assert.equal(job.state, 'queued');
    assert.equal(job.progress.pct, 0);
    const onDisk = JSON.parse(fs.readFileSync(path.join(store.dir, `${job.id}.json`), 'utf8'));
    assert.equal(onDisk.kind, 'download-llamacpp');
    assert.deepEqual(onDisk.input, { build: 'b10733' });
  });
});

test('progress never rewinds and is clamped to 0..100', () => {
  withStore((store) => {
    const job = store.create('build-llamacpp');
    store.progress(job.id, { phase: 'compile', pct: 40 });
    store.progress(job.id, { phase: 'compile', pct: 10 });
    assert.equal(store.read(job.id).progress.pct, 40);
    store.progress(job.id, { pct: 400 });
    assert.equal(store.read(job.id).progress.pct, 100);
    store.progress(job.id, { pct: -5 });
    assert.equal(store.read(job.id).progress.pct, 100);
  });
});

test('a finished job ignores later progress', () => {
  withStore((store) => {
    const job = store.create('install-payload');
    store.finish(job.id, { state: 'succeeded', result: { files: 3 } });
    store.progress(job.id, { pct: 5 });
    assert.equal(store.read(job.id).progress.pct, 100);
    assert.deepEqual(store.read(job.id).result, { files: 3 });
  });
});

test('recover fails anything left mid-flight, keeps its log, and is idempotent', () => {
  withStore((store) => {
    const a = store.create('download-llamacpp');
    store.transition(a.id, { state: 'running', startedAt: new Date().toISOString() });
    store.appendLog(a.id, 'downloading 10%');
    const b = store.create('build-llamacpp');
    store.finish(b.id, { state: 'succeeded' });

    const recovered = store.recover();
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0].id, a.id);
    assert.equal(recovered[0].state, 'failed');
    assert.equal(recovered[0].error.code, 'interrupted');

    assert.match(store.readLog(a.id).lines.join('\n'), /downloading 10%/);
    assert.equal(store.read(b.id).state, 'succeeded');
    assert.deepEqual(store.recover(), [], 'second recovery finds nothing to do');
  });
});

test('an unknown job id cannot reach the filesystem', () => {
  withStore((store) => {
    assert.throws(() => store.read('../../etc/passwd'), /invalid job id/);
    assert.throws(() => store.readLog('..%2fescape'), /invalid job id/);
  });
});

test('corrupt persisted jobs fail visibly instead of disappearing during recovery', () => {
  withStore((store) => {
    const job = store.create('install-payload');
    fs.writeFileSync(path.join(store.dir, `${job.id}.json`), '{invalid');
    assert.throws(() => store.read(job.id), SyntaxError);
    assert.throws(() => store.list(), SyntaxError);
    assert.throws(() => store.recover(), SyntaxError);
  });
});

test('a persistence failure is observable and does not block later jobs', async () => {
  const dir = tempDir();
  try {
    const store = createJobStore({ dir });
    let firstId;
    const brokenStore = {
      ...store,
      create(...args) {
        const job = store.create(...args);
        firstId ??= job.id;
        return job;
      },
      transition(id, patch) {
        if (id === firstId) throw new Error('simulated disk failure');
        return store.transition(id, patch);
      },
      finish(id, patch) {
        if (id === firstId) throw new Error('simulated disk failure');
        return store.finish(id, patch);
      },
    };
    const runner = createJobRunner({
      store: brokenStore,
      handlers: { 'install-payload': async () => ({ ok: true }) },
    });
    const first = runner.submit('install-payload');
    const second = runner.submit('install-payload');
    await assert.rejects(runner.wait(first.id), /simulated disk failure/);
    await runner.wait(second.id);
    assert.equal(store.read(second.id).state, 'succeeded');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a run reaches succeeded and keeps its result', async () => {
  const dir = tempDir();
  try {
    const store = createJobStore({ dir });
    const runner = createJobRunner({
      store,
      handlers: {
        'install-payload': async ({ progress, log }) => {
          progress({ phase: 'copy', pct: 50 });
          log('copied 1 of 2');
          progress({ phase: 'copy', pct: 100 });
          return { files: 2 };
        },
      },
    });
    const job = runner.submit('install-payload', { root: 'x' });
    await runner.wait(job.id);
    const done = store.read(job.id);
    assert.equal(done.state, 'succeeded');
    assert.deepEqual(done.result, { files: 2 });
    assert.equal(done.progress.pct, 100);
    assert.match(store.readLog(job.id).lines.join('\n'), /copied 1 of 2/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a handler error becomes failed with a readable code, not a throw', async () => {
  const dir = tempDir();
  try {
    const store = createJobStore({ dir });
    const runner = createJobRunner({
      store,
      handlers: {
        'build-llamacpp': async () => {
          const error = new Error('cmake exited 1');
          error.code = 'build_failed';
          throw error;
        },
      },
    });
    const job = runner.submit('build-llamacpp');
    await runner.wait(job.id);
    const done = store.read(job.id);
    assert.equal(done.state, 'failed');
    assert.equal(done.error.code, 'build_failed');
    assert.match(done.error.message, /cmake exited 1/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cancel aborts a running handler and yields cancelled', async () => {
  const dir = tempDir();
  try {
    const store = createJobStore({ dir });
    let sawAbort = false;
    const runner = createJobRunner({
      store,
      handlers: {
        'download-llamacpp': ({ signal }) => new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => {
            sawAbort = true;
            reject(new Error('aborted'));
          });
        }),
      },
    });
    const job = runner.submit('download-llamacpp');
    await new Promise((r) => setTimeout(r, 10));
    const res = runner.cancel(job.id);
    assert.equal(res.ok, true);
    await runner.wait(job.id);
    assert.equal(sawAbort, true);
    assert.equal(store.read(job.id).state, 'cancelled');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a job cancelled while queued never starts', async () => {
  const dir = tempDir();
  try {
    const store = createJobStore({ dir });
    const started = [];
    let release;
    const gate = new Promise((r) => { release = r; });
    const runner = createJobRunner({
      store,
      handlers: {
        'build-llamacpp': async ({ input }) => {
          started.push(input.n);
          if (input.n === 1) await gate;
          return { n: input.n };
        },
      },
    });

    const first = runner.submit('build-llamacpp', { n: 1 });
    const second = runner.submit('build-llamacpp', { n: 2 });
    await new Promise((r) => setTimeout(r, 10));
    const cancelSecond = runner.cancel(second.id);
    assert.equal(cancelSecond.ok, true);
    assert.equal(store.read(second.id).state, 'cancelled');

    release();
    await runner.wait(first.id);
    await runner.wait(second.id);
    assert.deepEqual(started, [1], 'the cancelled job must never enter the handler');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('same kind is serialized; different kinds run concurrently', async () => {
  const dir = tempDir();
  try {
    const store = createJobStore({ dir });
    const order = [];
    let releaseBuild;
    const buildGate = new Promise((r) => { releaseBuild = r; });
    const runner = createJobRunner({
      store,
      handlers: {
        'build-llamacpp': async ({ input }) => { order.push(`build:${input.n}`); await buildGate; return {}; },
        'download-llamacpp': async ({ input }) => { order.push(`download:${input.n}`); return {}; },
      },
    });

    const b1 = runner.submit('build-llamacpp', { n: 1 });
    const b2 = runner.submit('build-llamacpp', { n: 2 });
    const d1 = runner.submit('download-llamacpp', { n: 1 });
    await new Promise((r) => setTimeout(r, 10));

    assert.deepEqual(order, ['build:1', 'download:1'], 'the second build waits; the download does not');
    releaseBuild();
    await Promise.all([runner.wait(b1.id), runner.wait(b2.id), runner.wait(d1.id)]);
    assert.deepEqual(order, ['build:1', 'download:1', 'build:2']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cancelling a finished job says too_late', async () => {
  const dir = tempDir();
  try {
    const store = createJobStore({ dir });
    const runner = createJobRunner({ store, handlers: { 'apply-update': async () => ({}) } });
    const job = runner.submit('apply-update');
    await runner.wait(job.id);
    const res = runner.cancel(job.id);
    assert.equal(res.ok, false);
    assert.equal(res.code, 'too_late');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an unknown kind fails the job instead of hanging', async () => {
  const dir = tempDir();
  try {
    const store = createJobStore({ dir });
    const runner = createJobRunner({ store, handlers: {} });
    const job = runner.submit('mystery');
    await runner.wait(job.id);
    assert.equal(store.read(job.id).state, 'failed');
    assert.equal(store.read(job.id).error.code, 'unknown_kind');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
