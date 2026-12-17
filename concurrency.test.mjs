import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomInt } from 'node:crypto';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { createExecutor, serverOptions } from './server.mjs';
import { createQueue } from './queue.mjs';
import { canonicalUrl, changeFile } from './files.mjs';

const fixtureUrl = key => canonicalUrl('https://www.figma.com/design/' + key + '/Example');
const screen = { title: 'Draft', width: 390, height: 844, brief: 'A welcome screen' };

// Drive a real loopback MCP server. Each fake CLI invocation blocks until the
// test releases it, making scheduling assertions independent of polling delays.
async function bridge(t, options = {}) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'bridge-queue-'));
  const config = {
    version: 1, token: randomBytes(32).toString('hex'), fileUrl: fixtureUrl('FileOne1'),
    agyPath: join(root, 'fake-agy'), model: 'gemini-test'
  };
  const calls = [];
  const runner = async (_prompt, cfg, operation, signal, { cwd, args }) => {
    const { promise, resolve, reject } = Promise.withResolvers();
    const abort = () => reject(new Error('Aborted'));
    calls.push({
      file: cfg.fileUrl, operation, args, cwd, reject,
      finish: async (evidence = 'ok') => {
        resolve({ ok: true, report: { outcome: 'completed', evidence } });
        await nextTurn();
      }
    });
    if (signal.aborted) abort();
    signal.addEventListener('abort', abort, { once: true });
    try { return await promise; }
    finally { signal.removeEventListener('abort', abort); }
  };
  let server;
  t.after(async () => {
    try {
      if (server?.listening) {
        await server.stopJobs();
        await new Promise(resolve => server.close(resolve));
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  // The server's Host check needs the actual bound port in its config.
  for (let attempt = 0; ; attempt++) {
    config.port = randomInt(20000, 32000);
    server = createExecutor(config, { root, runner, drafts: true, log() {}, ...options });
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(config.port, '127.0.0.1', resolve);
      });
      break;
    } catch (e) {
      if (e.code !== 'EADDRINUSE' || attempt >= 5) throw e;
    }
  }

  let id = 0;
  const call = async (name, args = {}, expectedError = false) => {
    const response = await fetch('http://127.0.0.1:' + config.port + '/mcp', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(3000),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + config.token },
      body: JSON.stringify({ id: ++id, jsonrpc: '2.0', method: 'tools/call', params: { name, arguments: args } })
    });
    assert.equal(response.status, 200);
    const { result } = await response.json();
    assert.equal(Boolean(result.isError), expectedError, name + ' result: ' + result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  const counts = async (active, queued) => {
    const ping = await call('ping');
    assert.equal(ping.maxConcurrent, options.maxConcurrent ?? 2);
    assert.equal(ping.maxQueued, options.maxQueued ?? 16);
    assert.equal(ping.activeJobs, active);
    assert.equal(ping.queuedJobs, queued);
    assert.equal(ping.running, active + queued > 0);
  };
  return {
    server, calls, call, counts,
    stat: ({ jobId }) => call('stat', { jobId }),
    add: (alias, key, write = true) => changeFile(root, config, 'add', alias, fixtureUrl(key), write),
    remove: alias => changeFile(root, config, 'remove', alias)
  };
}

test('parallel reads use private working directories and preserve out-of-order results', async t => {
  const { call, calls, stat, counts } = await bridge(t);
  await counts(0, 0);
  const first = await call('peek', { nodeId: '1:1' });
  const second = await call('peek', { file: 'test', nodeId: '1:2' });
  const third = await call('who');
  await counts(2, 1);
  assert.equal(calls.length, 2);
  assert.notEqual(calls[0].cwd, calls[1].cwd);
  assert.equal((await stat(third)).status, 'queued');
  await calls[1].finish('second');
  await counts(2, 0);
  assert.equal(calls[2].operation, 'who');
  assert.ok(existsSync(calls[0].cwd));
  assert.ok(!existsSync(calls[1].cwd));
  assert.equal((await stat(first)).status, 'running');
  assert.equal((await stat(second)).result.report.evidence, 'second');
  await calls[2].finish('third');
  await calls[0].finish('first');
  await counts(0, 0);
  assert.equal((await stat(first)).result.report.evidence, 'first');
  assert.equal((await stat(third)).status, 'reported_completed');
  assert.ok(calls.every(c => !existsSync(c.cwd)));
});

test('same-file writes wait for all readers and fence later reads, even with a free slot', async t => {
  const { call, calls, counts, stat, add } = await bridge(t, { maxConcurrent: 4 });
  add('other', 'FileTwo2');
  await call('peek');
  await call('review', { file: 'test', nodeId: '1:1' });
  const first = await call('wire', screen);
  const second = await call('draft', { ...screen, file: 'test' });
  const last = await call('peek', { file: 'test' });
  await call('draft', { ...screen, file: 'other' });
  await counts(3, 3);
  assert.equal(calls[2].file, fixtureUrl('FileTwo2'));
  await calls[0].finish();
  await counts(2, 3);
  await calls[1].finish();
  await counts(2, 2);
  assert.equal((await stat(first)).status, 'running');
  assert.equal((await stat(second)).status, 'queued');
  await calls[3].finish();
  assert.equal((await stat(second)).status, 'running');
  assert.equal((await stat(last)).status, 'queued');
  await calls[4].finish();
  assert.equal((await stat(last)).status, 'running');
  await calls[5].finish();
  await calls[2].finish();
  await counts(0, 0);
});

test('file lock follows the canonical file when an active write alias is renamed', async t => {
  const { call, calls, counts, add, remove } = await bridge(t);
  add('old', 'FileTwo2');
  await call('draft', { ...screen, file: 'old' });
  remove('old');
  add('new', 'FileTwo2');
  await call('wire', { ...screen, file: 'new' });
  await counts(1, 1);
  await calls[0].finish();
  await counts(1, 0);
  assert.equal(calls[1].file, calls[0].file);
  await calls[1].finish();
});

test('queued writes recheck deleted, redirected and read-only aliases without blocking later work', async t => {
  const { call, calls, counts, add, remove, stat } = await bridge(t, { maxConcurrent: 1 });
  await call('who');
  const pending = [];
  for (const alias of ['gone', 'redirected', 'readonly']) {
    add(alias, 'Key' + alias);
    pending.push(await call('wire', { ...screen, file: alias }));
  }
  const valid = await call('peek');
  await counts(1, 4);
  for (const alias of ['gone', 'redirected', 'readonly']) remove(alias);
  add('redirected', 'DifferentKey');
  add('readonly', 'Keyreadonly', false);
  await calls[0].finish();
  await counts(1, 0);
  for (const job of pending) assert.ok(['failed', 'cancelled'].includes((await stat(job)).status));
  assert.deepEqual(calls.map(c => c.operation), ['who', 'peek']);
  assert.equal((await stat(valid)).status, 'running');
  await calls[1].finish();
});

test('failed readers free queue capacity and ambiguous writes are never retried', async t => {
  const { call, calls, counts, stat } = await bridge(t, { maxConcurrent: 1, maxQueued: 1 });
  const read = await call('peek');
  const write = await call('draft', screen);
  await call('peek', {}, true);
  await counts(1, 1);
  calls[0].reject(new Error('Read failed'));
  assert.equal((await stat(read)).status, 'failed');
  await counts(1, 0);
  const after = await call('who');
  calls[1].reject(new Error('Disconnected'));
  assert.equal((await stat(write)).status, 'outcome_unknown');
  assert.equal((await stat(after)).status, 'running');
  assert.deepEqual(calls.map(c => c.operation), ['peek', 'draft', 'who']);
  await calls[2].finish();
  await counts(0, 0);
});

test('an uncertain write cancels pending edits only for its own file', async t => {
  const { call, calls, stat, counts, add } = await bridge(t, { maxConcurrent: 1 });
  add('other', 'FileTwo2');
  const write = await call('draft', screen);
  const blocked = await call('wire', screen);
  const inspect = await call('peek', { file: 'test' });
  const alsoBlocked = await call('edit', { nodeId: '1:1', before: 'A', after: 'B' });
  const independent = await call('draft', { ...screen, file: 'other' });
  calls[0].reject(new Error('Lost write response'));
  await counts(1, 1);
  assert.equal((await stat(write)).status, 'outcome_unknown');
  for (const job of [blocked, alsoBlocked]) assert.equal((await stat(job)).status, 'cancelled');
  assert.equal((await stat(inspect)).status, 'running');
  await calls[1].finish();
  assert.equal((await stat(independent)).status, 'running');
  assert.deepEqual(calls.map(c => c.operation), ['draft', 'peek', 'draft']);
  await calls[2].finish();
  await counts(0, 0);
});

test('bulk cancellation keeps the uncertain write and every cancelled job queryable', async t => {
  const { call, calls, counts, stat } = await bridge(t, { maxConcurrent: 1, maxQueued: 64 });
  const first = await call('draft', screen);
  const pending = [];
  for (let i = 0; i < 64; i++) pending.push(await call('wire', screen));
  await counts(1, 64);
  calls[0].reject(new Error('Lost write response'));
  await counts(0, 0);
  assert.equal(calls.length, 1);
  assert.equal((await stat(first)).status, 'outcome_unknown');
  for (const job of pending) assert.equal((await stat(job)).status, 'cancelled');
});

test('evicting completed history never removes an active write or its pending reader', async t => {
  const { call, calls, counts, stat, add } = await bridge(t);
  add('other', 'FileTwo2', false);
  const writer = await call('wire', screen);
  const reader = await call('peek');
  // Keep another file busy long enough to exceed the 64-entry history.
  for (let i = 0; i < 70; i++) {
    const job = await call('peek', { file: 'other' });
    assert.equal(job.status, 'running');
    await calls.at(-1).finish();
  }
  await counts(1, 1);
  assert.equal((await stat(writer)).status, 'running');
  assert.equal((await stat(reader)).status, 'queued');
  await calls[0].finish();
  assert.equal((await stat(reader)).status, 'running');
  await calls.at(-1).finish();
  await counts(0, 0);
});

test('default pending limit is 16 and shutdown cancels queued work without dispatch', async t => {
  const { call, calls, counts, server, stat, add } = await bridge(t);
  add('other', 'FileTwo2');
  const first = await call('draft', screen);
  const second = await call('wire', { ...screen, file: 'other' });
  const queue = await Promise.all(Array.from({ length: 16 }, () => call('peek')));
  await call('who', {}, true);
  await counts(2, 16);
  assert.equal(new Set(queue.map(job => job.jobId)).size, 16);
  await server.stopJobs();
  await counts(0, 0);
  await call('peek', {}, true);
  for (const job of [first, second]) assert.equal((await stat(job)).status, 'outcome_unknown');
  for (const job of queue) assert.equal((await stat(job)).status, 'cancelled');
  assert.equal(calls.length, 2);
  assert.ok(calls.every(c => !existsSync(c.cwd)));
});

test('explicit flags override individual saved values and preserve draft opt-in', () => {
  const saved = { maxConcurrent: 8, maxQueued: 64 };
  assert.deepEqual(serverOptions([]), { drafts: false, maxConcurrent: 2, maxQueued: 16 });
  assert.deepEqual(serverOptions([], saved), { drafts: false, ...saved });
  assert.deepEqual(serverOptions(['--queue-size=0'], saved), { drafts: false, maxConcurrent: 8, maxQueued: 0 });
  assert.deepEqual(serverOptions(['--drafts','--concurrency','12','--queue-size','80'], saved),
    { drafts: true, maxConcurrent: 12, maxQueued: 80 });
});

test('invalid limits do not silently start a server', () => {
  for (const flag of ['--concurrency','--queue-size']) {
    for (const v of ['-1','1.1','3e3','0xff','','Infinity','9007199254740992',' '])
      assert.throws(() => serverOptions([flag+'='+v]));
    assert.throws(() => serverOptions([flag]));
    assert.throws(() => serverOptions([flag,'1',flag,'2']));
  }
  assert.throws(() => serverOptions(['--concurrency=0']));
  for (const bad of [{maxConcurrent:0},{maxQueued:-1},{maxQueued:null},{maxConcurrent:'2'}])
    assert.throws(() => serverOptions([],bad));
});

test('larger limits are enforced through MCP and a free slot drains the queue', async t => {
  const { call, calls, counts, stat } = await bridge(t, serverOptions(['--drafts','--concurrency=12','--queue-size=64']));
  for (let i = 0; i < 12; i++) assert.equal((await call('peek')).status, 'running');
  const waiting = [];
  for (let i = 0; i < 64; i++) waiting.push(await call('peek'));
  await counts(12,64);
  assert.equal((await stat(waiting.at(-1))).queuePosition,64);
  await call('peek',{},true);
  await calls[0].finish();
  await counts(12,63);
  assert.equal((await stat(waiting[0])).status,'running');
});

test('zero waiting capacity rejects conflicts but admits unrelated work immediately', async t => {
  const { call, counts, add } = await bridge(t, { maxQueued: 0 });
  add('other','AnotherFile');
  await call('draft',screen);
  await call('peek',{},true);
  await call('wire',screen,true);
  assert.equal((await call('peek',{file:'other'})).status,'running');
  await call('who',{},true);
  await counts(2,0);
});

test('jobs returns independent live pages with absolute queue positions and no private data', async t => {
  const hold = Promise.withResolvers();
  const queue = createQueue({
    log() {},
    execute: ({ job }) => {
      job.internalHint = 'private runner data';
      return hold.promise;
    }
  });
  t.after(async () => {
    hold.resolve({ ok: true });
    await queue.stop();
  });
  const request = {
    name: 'wire', args: { file: 'test', ...screen }, key: fixtureUrl('FileOne1'),
    write: true, digest: 'private-digest'
  };
  const first = queue.submit(request);
  const pending = Array.from({ length: 3 }, () => queue.submit(request));
  const account = queue.submit({ name: 'who', key: null, args: {}, write: false });
  await nextTurn();
  const page = queue.jobs({ limit: 3 });
  assert.deepEqual(page, {
    activeJobs: 2, queuedJobs: 3, total: 5, offset: 0, limit: 3, nextOffset: 3,
    items: [
      { jobId: first.jobId, operation: 'wire', status: 'running', file: 'test',
        submittedAt: first.submittedAt, startedAt: first.startedAt },
      { jobId: account.jobId, operation: 'who', status: 'running',
        submittedAt: account.submittedAt, startedAt: account.startedAt },
      { jobId: pending[0].jobId, operation: 'wire', status: 'queued', file: 'test',
        submittedAt: pending[0].submittedAt, queuePosition: 1 }
    ]
  });
  const tail = queue.jobs({ offset: page.nextOffset });
  assert.equal(tail.limit, 50);
  assert.equal(tail.nextOffset, null);
  assert.deepEqual(tail.items.map(j => [j.jobId, j.queuePosition]),
    [[pending[1].jobId, 2], [pending[2].jobId, 3]]);
  page.items[0].status = 'tampered';
  page.items[2].file = 'other';
  assert.equal(queue.stat(first.jobId).status, 'running');
  assert.equal(queue.stat(pending[0].jobId).file, 'test');
  assert.deepEqual(queue.jobs({ offset: Number.MAX_SAFE_INTEGER }).items, []);
  assert.equal(queue.jobs({ offset: 5 }).nextOffset, null);
  hold.resolve({ ok: true });
  await nextTurn();
  assert.equal(queue.stat(pending[2].jobId).status, 'reported_completed');
  assert.deepEqual(queue.jobs(), {
    activeJobs: 0, queuedJobs: 0, total: 0, offset: 0, limit: 50, items: [], nextOffset: null
  });
});

test('jobs validates page boundaries and caps each response even for large queues', async t => {
  const queue = createQueue({ maxQueued: 101, log() {}, execute: async () => ({ ok: true }) });
  t.after(() => queue.stop());
  for (const offset of [-1, 0.1, '1', null, Number.MAX_SAFE_INTEGER + 1])
    assert.throws(() => queue.jobs({ offset }));
  for (const limit of [0, -1, 1.1, '1', null, 101])
    assert.throws(() => queue.jobs({ limit }));
  for (let i = 0; i < 102; i++)
    queue.submit({ name: 'wire', args: {}, key: 'a', write: true });
  assert.equal(queue.jobs().items.length, 50);
  const page = queue.jobs({ limit: 100 });
  assert.equal(page.items.length, 100);
  assert.equal(page.nextOffset, 100);
  const last = queue.jobs({ offset: 101, limit: 1 });
  assert.equal(last.items[0].queuePosition, 101);
  assert.equal(last.nextOffset, null);
});

test('only incomplete reads with explicit partial evidence have partial status', async t => {
  const queue = createQueue({ log() {}, execute: async ({ args }) => args.result });
  t.after(() => queue.stop());
  const submit = (write, result) => queue.submit({
    name: write ? 'wire' : 'review', args: { result }, key: 'a', write
  });
  const partial = submit(false, { ok: false, partial: true, report: { evidence: 'Section A' } });
  const blocked = submit(false, { ok: false, partial: 'true' });
  const completed = submit(false, { ok: true, partial: true });
  const failed = submit(true, { ok: false, partial: true });
  const unknown = submit(true, { ok: false, partial: true, outcomeUnknown: true });
  const cancelled = submit(true, { ok: true });
  await nextTurn();
  assert.deepEqual([partial, blocked, completed, failed, unknown, cancelled].map(j => queue.stat(j.jobId).status),
    ['partial', 'failed', 'reported_completed', 'failed', 'outcome_unknown', 'cancelled']);
  assert.equal(queue.stat(partial.jobId).result.report.evidence, 'Section A');
  assert.equal(queue.stat(cancelled.jobId).startedAt, undefined);
  assert.equal(new Date(queue.stat(cancelled.jobId).finishedAt).toISOString(), queue.stat(cancelled.jobId).finishedAt);
  assert.equal(queue.jobs().total, 0);
});

test('stat consistently reports UTC timestamps and still expires old results', async t => {
  const queue = createQueue({ log() {}, execute: async () => ({ ok: true }) });
  t.after(() => queue.stop());
  const { jobId } = queue.submit({ name: 'peek', args: {}, key: 'a', write: false });
  await nextTurn();
  const { submittedAt, startedAt, finishedAt } = queue.stat(jobId);
  for (const timestamp of [submittedAt, startedAt, finishedAt])
    assert.equal(new Date(timestamp).toISOString(), timestamp);
  assert.ok(submittedAt <= startedAt && startedAt <= finishedAt);
  const expires = Date.parse(finishedAt) + 30 * 60_000;
  const clock = t.mock.method(Date, 'now', () => expires - 1);
  assert.equal(queue.stat(jobId).status, 'reported_completed');
  clock.mock.mockImplementation(() => expires + 1);
  assert.throws(() => queue.stat(jobId), /expired/);
});
