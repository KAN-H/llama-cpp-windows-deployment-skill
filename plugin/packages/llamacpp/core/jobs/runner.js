/**
 * Job runner: executes handlers one at a time per `kind`.
 *
 * Two rules the store cannot enforce on its own:
 *   - same kind = single writer (a second CUDA build must not start while the
 *     first is linking), so submissions queue behind the previous run;
 *   - cancel aborts the handler's signal and marks the job cancelled, but a
 *     queued job is cancelled before it ever starts.
 *
 * Handlers own process spawning. They receive `signal` and must kill their
 * child on abort; the runner only guarantees the state transitions.
 */
import { currentLang, runWithLang } from '../../lib/msg.js';
export function createJobRunner({ store, handlers }) {
  const active = new Map(); // id -> AbortController
  const skipped = new Set(); // cancelled while queued
  const chains = new Map(); // kind -> tail promise
  const settled = new Map(); // id -> promise

  async function execute(job) {
    if (skipped.has(job.id)) {
      store.finish(job.id, { state: 'cancelled' });
      store.appendLog(job.id, 'cancelled before it started');
      return;
    }
    const handler = handlers[job.kind];
    if (typeof handler !== 'function') {
      store.finish(job.id, {
        state: 'failed',
        error: { code: 'unknown_kind', message: `no handler for kind "${job.kind}"` },
      });
      return;
    }

    const controller = new AbortController();
    active.set(job.id, controller);
    try {
      store.transition(job.id, { state: 'running', startedAt: new Date().toISOString() });
      store.appendLog(job.id, `started ${job.kind}`);
      const result = await handler({
        input: job.input,
        signal: controller.signal,
        progress: (value) => store.progress(job.id, value),
        log: (line) => store.appendLog(job.id, line),
      });
      if (controller.signal.aborted) {
        store.finish(job.id, { state: 'cancelled', result: result ?? null });
        store.appendLog(job.id, 'cancelled');
        return;
      }
      store.finish(job.id, { state: 'succeeded', result: result ?? null, progress: { phase: 'done', pct: 100, detail: null } });
      store.appendLog(job.id, 'succeeded');
    } catch (error) {
      const aborted = controller.signal.aborted;
      const code = aborted ? 'cancelled' : (error?.code || 'failed');
      const failure = { code, message: String(error?.message ?? error) };
      if (!aborted && error?.hint) failure.hint = String(error.hint);
      if (!aborted && error?.detail && typeof error.detail === 'object') failure.detail = error.detail;
      store.finish(job.id, {
        state: aborted ? 'cancelled' : 'failed',
        error: aborted ? null : failure,
      });
      store.appendLog(job.id, aborted ? 'cancelled' : `failed: ${String(error?.message ?? error)}`);
    } finally {
      active.delete(job.id);
    }
  }

  /**
   * @param {string} kind
   * @param {object} [input]
   * @returns {object} the queued job record
   */
  function submit(kind, input = {}) {
    const job = store.create(kind, input);
    // The handler (and its job log) runs after the HTTP response, so carry the
    // submitter's language into the background execution explicitly.
    const lang = currentLang();
    const prev = chains.get(kind) || Promise.resolve();
    const run = prev.then(() => runWithLang(lang, () => execute(job)));
    chains.set(kind, run.catch(() => {
      console.error(`[llamacpp jobs] ${job.id} could not be persisted; inspect the job error.`);
    }));
    settled.set(job.id, run);
    return job;
  }

  /** Resolve when a job reaches a terminal state (or immediately if unknown). */
  function wait(id) {
    return settled.get(id) || Promise.resolve();
  }

  /**
   * @param {string} id
   * @returns {{ ok: boolean, job?: object, code?: string, error?: string }}
   */
  function cancel(id) {
    const job = store.read(id);
    if (!job) return { ok: false, code: 'not_found', error: `unknown job: ${id}` };
    if (job.state === 'succeeded' || job.state === 'failed' || job.state === 'cancelled') {
      return { ok: false, code: 'too_late', error: `job already ${job.state}` };
    }
    const controller = active.get(id);
    if (controller) {
      controller.abort();
      return { ok: true, job: store.read(id) };
    }
    // Still queued behind an earlier job of the same kind.
    skipped.add(id);
    return { ok: true, job: store.finish(id, { state: 'cancelled' }) };
  }

  return { submit, cancel, wait, list: () => store.list(), get: (id) => store.read(id), readLog: store.readLog };
}
