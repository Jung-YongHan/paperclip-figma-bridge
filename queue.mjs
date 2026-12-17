// One process owns the queue. Jobs keep their own private execution context.
// Preserve arrival order between conflicting jobs, but let independent files
// progress even if the queue head is waiting on a long-running file operation.
import { randomUUID } from 'node:crypto';

const HISTORY_LIMIT = 64;
const HISTORY_TTL_MS = 30 * 60_000;
const conflicts = (a, b) => a.key === b.key && (a.write || b.write);

export function createQueue({ maxConcurrent = 2, maxQueued = 16, execute, log }) {
  if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > 4)
    throw new Error('Concurrency must be an integer from 1 to 4.');
  if (!Number.isInteger(maxQueued) || maxQueued < 0 || maxQueued > 16)
    throw new Error('Queue capacity must be an integer from 0 to 16.');

  const active = new Set();
  const waiting = [];
  const history = new Map();
  const controller = new AbortController();

  function gc() {
    const cutoff = Date.now() - HISTORY_TTL_MS;
    for (const [id, job] of history) {
      if (job.finishedAt < cutoff || history.size > HISTORY_LIMIT) history.delete(id);
    }
  }

  function transition(item, status, result) {
    const job = item.job;
    job.status = status;
    if (status === 'running') job.startedAt = new Date().toISOString();
    if (result) {
      job.result = result;
      job.finishedAt = Date.now();
      history.set(job.jobId, job);
      gc();
    }
    // Diagnostics should never cause a job to run twice or hold a file lock.
    try {
      log(JSON.stringify({ at: new Date().toISOString(), id: job.jobId, operation: job.operation, state: status }));
    } catch {}
  }

  function cancelWhere(predicate, message) {
    for (let i = waiting.length - 1; i >= 0; i--) {
      if (!predicate(waiting[i])) continue;
      const [item] = waiting.splice(i, 1);
      transition(item, 'cancelled', { ok: false, message, outcomeUnknown: false });
    }
  }

  function eligible(item, index) {
    if (active.size >= maxConcurrent) return false;
    for (const running of active) if (conflicts(running, item)) return false;
    for (let i = 0; i < index; i++) if (conflicts(waiting[i], item)) return false;
    return true;
  }

  async function run(item) {
    let result;
    try {
      result = await execute(item, controller.signal);
      if (!result || typeof result.ok !== 'boolean') throw Error('Invalid runner result');
    } catch {
      result = { ok: false, outcomeUnknown: item.write, message: 'Runner error. Inspect the target before retrying a write.' };
    }
    if (controller.signal.aborted && item.write && !result.ok) {
      result = { ...result, outcomeUnknown: true };
    }
    const status = result.ok ? 'reported_completed' : result.outcomeUnknown ? 'outcome_unknown' : 'failed';
    transition(item, status, result);
    if (item.write && status === 'outcome_unknown') {
      cancelWhere(next => next.write && next.key === item.key,
        'An earlier write to this file is uncertain. Inspect Figma before submitting a new request.');
    }
    active.delete(item);
    pump();
  }

  function pump() {
    while (!controller.signal.aborted && waiting.length && active.size < maxConcurrent) {
      const i = waiting.findIndex(eligible);
      if (i < 0) break;
      const [item] = waiting.splice(i, 1);
      active.add(item);
      transition(item, 'running');
      item.done = Promise.resolve().then(() => run(item));
    }
  }

  function submit({ name, args, key, write, digest }) {
    if (controller.signal.aborted) throw Error('Shutting down.');
    const job = { jobId: randomUUID(), operation: name, status: 'queued', submittedAt: new Date().toISOString() };
    if (name !== 'who') job.file = args.file || 'test';
    const item = { job, key, write, args, digest };
    if (waiting.length >= maxQueued && !eligible(item, waiting.length))
      throw Error('Queue full. Request was not accepted. Wait for pending work to finish.');
    waiting.push(item);
    transition(item, 'queued');
    pump();
    return { ...job, pollWith: 'stat', pollAfterSeconds: 5 };
  }

  function stat(id) {
    gc();
    for (const { job } of active) if (job.jobId === id) return job;
    const index = waiting.findIndex(item => item.job.jobId === id);
    if (index >= 0) return { ...waiting[index].job, queuePosition: index + 1 };
    if (!history.has(id)) throw Error('Job not found or expired.');
    return history.get(id);
  }

  function counts() {
    return {
      running: active.size + waiting.length > 0, activeJobs: active.size,
      queuedJobs: waiting.length, maxConcurrent, maxQueued
    };
  }

  async function stop() {
    controller.abort();
    cancelWhere(() => true, 'Server stopped before the job could run.');
    await Promise.allSettled([...active].map(item => item.done));
  }

  return { submit, stat, counts, stop };
}
