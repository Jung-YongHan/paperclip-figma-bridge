// One process owns the queue. Jobs keep their own private execution context.
// Preserve arrival order between conflicting jobs, but let independent files
// progress even if the queue head is waiting on a long-running file operation.
import { randomBytes, randomUUID } from 'node:crypto';

const MIN_HISTORY_LIMIT = 64;
const HISTORY_TTL_MS = 30 * 60_000;
const conflicts = (a, b) => a.key === b.key && (a.write || b.write);

export function queueLimits({ maxConcurrent = 2, maxQueued = 16 } = {}) {
  if (!Number.isSafeInteger(maxConcurrent) || maxConcurrent < 1)
    throw Error('Concurrency must be a positive safe integer.');
  if (!Number.isSafeInteger(maxQueued) || maxQueued < 0)
    throw Error('Queue size must be a non-negative safe integer.');
  return { maxConcurrent, maxQueued };
}

export function createQueue({ execute, log, onForget, onFinish, ...options }) {
  const { maxConcurrent, maxQueued } = queueLimits(options);
  // A single uncertain write can cancel every waiting edit. Retain the
  // triggering result as well as the statuses for the entire batch.
  const historyLimit = Math.max(MIN_HISTORY_LIMIT, maxConcurrent + maxQueued);
  const active = new Set();
  const waiting = [];
  const history = new Map();
  let stopped = false;

  function gc() {
    const cutoff = Date.now() - HISTORY_TTL_MS;
    for (const [id, job] of history) {
      // Map entries are inserted in completion order.
      if (Date.parse(job.finishedAt) >= cutoff && history.size <= historyLimit) break;
      history.delete(id);
      onForget?.(id);
    }
  }

  function transition(item, status, result) {
    const job = item.job;
    job.status = status;
    if (status === 'running') job.startedAt = new Date().toISOString();
    if (result) {
      job.result = result;
      job.finishedAt = new Date().toISOString();
      history.set(job.jobId, job);
      onFinish?.(job);
      gc();
    }
    // Diagnostics should never cause a job to run twice or hold a file lock.
    try {
      log(JSON.stringify({ at: new Date().toISOString(), id: job.queueRef ?? job.jobId, operation: job.operation, state: status }));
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
      result = await execute(item, item.controller.signal);
      if (!result || typeof result.ok !== 'boolean') throw Error('Invalid runner result');
    } catch {
      result = { ok: false, outcomeUnknown: item.write, message: 'Runner error. Inspect the target before retrying a write.' };
    }
    if (stopped && item.write && !result.ok) {
      result = { ...result, outcomeUnknown: true };
    }
    const status = result.ok ? 'reported_completed'
      : (!item.write || item.job.operation==='create_file') && result.partial === true ? 'partial'
      : result.outcomeUnknown ? 'outcome_unknown' : 'failed';
    transition(item, status, result);
    if (item.write && status === 'outcome_unknown') {
      cancelWhere(next => next.write && next.key === item.key,
        'An earlier write to this file is uncertain. Inspect Figma before submitting a new request.');
    }
    active.delete(item);
    pump();
  }

  function pump() {
    while (!stopped && waiting.length && active.size < maxConcurrent) {
      const i = waiting.findIndex(eligible);
      if (i < 0) break;
      const [item] = waiting.splice(i, 1);
      item.controller = new AbortController();
      active.add(item);
      transition(item, 'running');
      item.done = Promise.resolve().then(() => run(item));
    }
  }

  function submit({ name, args, key, write, digest }) {
    if (stopped) throw Error('Shutting down.');
    const job = { jobId: randomUUID(), operation: name, status: 'queued', submittedAt: new Date().toISOString() };
    // The shared connection has no authenticated per-agent identity. Only the
    // submitter receives the random job ID needed for image access. A separate
    // public reference correlates queue rows and logs without granting access.
    if (name === 'review' || name === 'handoff') job.queueRef = 'q_' + randomBytes(12).toString('hex');
    if (name !== 'who') job.file = args.alias || args.file || 'test';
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

  // Never include the private target key, job arguments or runner output.
  function summary({ jobId, queueRef, operation, status, submittedAt, file, startedAt }) {
    const view = { ...(queueRef ? {queueRef} : {jobId}), operation, status, submittedAt };
    if (file !== undefined) view.file = file;
    if (startedAt !== undefined) view.startedAt = startedAt;
    return view;
  }

  function jobs({ offset = 0, limit = 50 } = {}) {
    if (!Number.isSafeInteger(offset) || offset < 0 ||
        !Number.isSafeInteger(limit) || limit < 1 || limit > 100)
      throw Error('Use a non-negative integer offset and an integer limit from 1 to 100.');
    const activeJobs = active.size, queuedJobs = waiting.length;
    const total = activeJobs + queuedJobs;
    const items = [];
    // Each page is a fresh view, in start order followed by queue order.
    if (offset < activeJobs) {
      let index = 0;
      for (const { job } of active) {
        if (index++ < offset) continue;
        items.push(summary(job));
        if (items.length === limit) break;
      }
    }
    for (let i = Math.max(0, offset - activeJobs); i < queuedJobs && items.length < limit; i++) {
      items.push({ ...summary(waiting[i].job), queuePosition: i + 1 });
    }
    const nextOffset = offset + items.length < total ? offset + items.length : null;
    return { activeJobs, queuedJobs, total, offset, limit, items, nextOffset };
  }

  async function stop() {
    stopped = true;
    for (const item of active) item.controller.abort();
    cancelWhere(() => true, 'Server stopped before the job could run.');
    await Promise.allSettled([...active].map(item => item.done));
  }

  return { submit, stat, counts, jobs, stop };
}
