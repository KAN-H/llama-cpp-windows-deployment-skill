/**
 * Job persistence and state machine.
 *
 * Jobs outlive a page refresh and a service restart, so progress lives on disk
 * rather than in memory: `<dir>/<id>.json` for state, `<dir>/<id>.log` for the
 * output a user needs when something fails.
 *
 * State machine: queued -> running -> (succeeded | failed | cancelled).
 * A `running` job found on startup was interrupted by a crash or a restart and
 * is reported as `failed` with code `interrupted`, never silently resumed: the
 * child process it was driving is gone, and pretending otherwise would show a
 * forever-spinning progress bar.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const STATES = ['queued', 'running', 'succeeded', 'failed', 'cancelled'];
const TERMINAL = new Set(['succeeded', 'failed', 'cancelled']);

const ID_SAFE = /^[A-Za-z0-9._-]+$/;

function nowIso() {
  return new Date().toISOString();
}

function atomicWrite(file, text) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

/**
 * @param {{ dir: string }} options
 */
export function createJobStore(options) {
  const dir = path.resolve(options.dir);
  fs.mkdirSync(dir, { recursive: true });

  const fileOf = (id) => path.join(dir, `${id}.json`);
  const logOf = (id) => path.join(dir, `${id}.log`);

  function assertId(id) {
    if (typeof id !== 'string' || !ID_SAFE.test(id)) throw new Error(`invalid job id: ${id}`);
  }

  function read(id) {
    assertId(id);
    let text;
    try {
      text = fs.readFileSync(fileOf(id), 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
    return JSON.parse(text);
  }

  function write(job) {
    assertId(job.id);
    atomicWrite(fileOf(job.id), `${JSON.stringify(job, null, 1)}\n`);
    return job;
  }

  function list() {
    const names = fs.readdirSync(dir).filter((name) => name.endsWith('.json') && !name.endsWith('.tmp'));
    const jobs = [];
    for (const name of names) {
      const job = read(name.slice(0, -'.json'.length));
      if (job) jobs.push(job);
    }
    return jobs.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  }

  function create(kind, input = {}) {
    const at = nowIso();
    const id = `${String(kind).replace(/[^A-Za-z0-9._-]/g, '-')}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const job = {
      id,
      kind: String(kind),
      state: 'queued',
      createdAt: at,
      startedAt: null,
      endedAt: null,
      progress: { phase: 'queued', pct: 0, detail: null },
      input: input && typeof input === 'object' ? input : {},
      result: null,
      error: null,
    };
    write(job);
    return job;
  }

  function transition(id, patch) {
    const job = read(id);
    if (!job) throw new Error(`unknown job: ${id}`);
    const next = { ...job, ...patch };
    if (!STATES.includes(next.state)) throw new Error(`invalid job state: ${next.state}`);
    return write(next);
  }

  function progress(id, value) {
    const job = read(id);
    if (!job || TERMINAL.has(job.state)) return job;
    const raw = Math.trunc(Number(value.pct));
    const pct = Number.isFinite(raw) ? Math.min(100, Math.max(0, raw)) : job.progress.pct;
    // Monotonic: a straggling callback must not rewind the bar.
    const next = {
      phase: typeof value.phase === 'string' && value.phase ? value.phase : job.progress.phase,
      pct: Math.max(job.progress.pct, pct),
      detail: value.detail === undefined ? job.progress.detail : value.detail,
    };
    return write({ ...job, progress: next });
  }

  function finish(id, patch) {
    const job = read(id);
    if (!job) throw new Error(`unknown job: ${id}`);
    if (TERMINAL.has(job.state)) return job;
    const merged = { ...job, ...patch, endedAt: nowIso() };
    // A succeeded job is 100% by definition; a failed or cancelled one keeps
    // the point it reached, which is what tells the user where it stopped.
    if (merged.state === 'succeeded') {
      merged.progress = { phase: 'done', pct: 100, detail: null };
    }
    return write(merged);
  }

  function appendLog(id, line) {
    assertId(id);
    fs.appendFileSync(logOf(id), `[${nowIso()}] ${String(line)}\n`, 'utf8');
  }

  function readLog(id, tail = 200) {
    assertId(id);
    try {
      const lines = fs.readFileSync(logOf(id), 'utf8').split(/\r?\n/).filter(Boolean);
      return { ok: true, lines: lines.slice(-Math.max(1, tail)), total: lines.length };
    } catch (error) {
      return { ok: false, lines: [], total: 0, error: String(error?.message ?? error) };
    }
  }

  /** Fail every job left mid-flight by a crash or restart. Returns them. */
  function recover() {
    const recovered = [];
    for (const job of list()) {
      if (job.state !== 'running' && job.state !== 'queued') continue;
      const next = write({
        ...job,
        state: 'failed',
        endedAt: nowIso(),
        error: { code: 'interrupted', message: 'the service stopped while this job was in flight' },
      });
      appendLog(next.id, 'interrupted: service stopped while the job was running');
      recovered.push(next);
    }
    return recovered;
  }

  return { dir, create, read, write, list, transition, progress, finish, appendLog, readLog, recover };
}
