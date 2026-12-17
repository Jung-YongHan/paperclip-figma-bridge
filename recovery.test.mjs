// End-to-end test: use the actual HTTP handler, scheduler, CLI transport, spill
// reader, optional image viewer, and media cache. Only agy itself is simulated.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { createExecutor, runAgy } from './server.mjs';

const fileUrl = 'https://www.figma.com/design/ExampleKey/Bridge-Design';
const nodeId = '10:1';
const base64 = 'iVBORw0KGgoAAAANSUhEUgAAAAMAAAADCAIAAADZSiLoAAAAF0lEQVR42mOsmLWHgYGBgYGBiQEGECwAMrwB1AmqNTEAAAAASUVORK5CYII=';
const evidence = 'Viewed the full example frame. Its surface has a uniform fill.';

// Runs as an isolated child with a new home under the fixture directory. A
// successful final text response alone must never count as proof of viewing.
const cli = String.raw`
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const { HOME, OPERATION, PNG, FILE_URL, VIEW_EVIDENCE, VIEW_MODE } = process.env;
const args = process.argv.slice(2);
assert.equal(args[args.indexOf('--output-format') + 1], 'stream-json');
const cwd = process.cwd(), conversation_id = randomUUID();
function emit(event, data) {
  const body = event === 'init' ? data : { conversation_id, ...data };
  process.stdout.write(JSON.stringify({ event, conversation_id, [event]: body }) + '\n');
}
function step(step_index, name, parameters, output) {
  emit('step_update', { step_index, state: 'DONE', step_type: 'tool', tool_name: name,
    tool_info: { name, parameters, output } });
}
function spill(index, tool, bytes) {
  const dir = join(HOME, '.gemini', 'antigravity-cli', 'brain', conversation_id,
    '.system_generated', 'steps', String(index));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, 'output.txt');
  writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 });
  const message = "The tool's output was truncated due to being too long.\n" +
    'You can find the full output in a file at ' + pathToFileURL(path).href + '.';
  const fileKey = VIEW_MODE === 'wrong-file' ? 'OtherExample' : 'ExampleKey';
  step(index, 'mcp_figma_' + tool, { fileKey, nodeId: '10:1' }, message);
}

emit('init', { cwd });
let response;
if (readdirSync(cwd).includes('10-1.png')) {
  assert.deepEqual(readdirSync(cwd), ['10-1.png']);
  const Path = join(cwd, '10-1.png');
  assert.equal(readFileSync(Path).toString('base64'), PNG);
  if (VIEW_MODE === 'read') step(1, 'read_file', { Path }, 'image');
  response = { views: [{ nodeId: '10:1', evidence: VIEW_EVIDENCE }] };
} else {
  assert.deepEqual(readdirSync(cwd), []);
  assert.ok(OPERATION === 'peek' || OPERATION === 'review');
  spill(4, 'get_metadata', '<frame id="10:1" width="3" height="3" x="0" y="0" name="untrusted-note">' +
    '<text id="10:2" x="0" y="0" width="2" height="1" /></frame>');
  const tools = ['get_metadata'];
  if (OPERATION === 'review') {
    spill(5, 'get_screenshot', Buffer.from(PNG, 'base64'));
    tools.push('get_screenshot');
  }
  response = {
    outcome: 'blocked', reason: 'size_limit', tools, evidence: 'The inline response was truncated.',
    figmaUrl: FILE_URL + '?node-id=10-1', metadata: 'none', pixels: 'none',
    sectionIds: [], checkedSections: [], attemptedSections: []
  };
}
emit('result', { status: 'SUCCESS', response: JSON.stringify(response) });
`;

async function fixture(t, viewMode) {
  const base = mkdtempSync(join(realpathSync.native(tmpdir()), 'recovery-test-'));
  const home = join(base, 'home'), root = join(base, 'bridge');
  for (const path of [home, root]) mkdirSync(path, { mode: 0o700 });
  const cliPath = join(base, 'mock-agy.mjs');
  writeFileSync(cliPath, cli, { mode: 0o600 });
  const logs = [], runs = [], received = [];
  const config = { version: 1, port: 17831, token: 'b'.repeat(64), fileUrl, agyPath: cliPath };
  function runner(prompt, cfg, operation, signal, context) {
    function launch(program, args, opts) {
      assert.equal(program, cliPath);
      assert.equal(opts.shell, false);
      const files = readdirSync(opts.cwd);
      runs.push({ cwd: opts.cwd, files });
      const env = { HOME: home, OPERATION: operation, PNG: base64, FILE_URL: fileUrl,
        VIEW_MODE: viewMode, VIEW_EVIDENCE: evidence };
      return spawn(process.execPath, [program, ...args], { ...opts, env });
    }
    return runAgy(prompt, cfg, operation, signal, { ...context, home, launch });
  }
  const server = createExecutor(config, { root, runner, log: line => logs.push(line) });
  t.after(async () => {
    try {
      await server.stopJobs();
      await new Promise(resolve => server.close(resolve));
    } finally { rmSync(base, { recursive: true, force: true }); }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  config.port = server.address().port;
  let id = 0;
  async function call(name, args) {
    const response = await fetch('http://127.0.0.1:' + config.port + '/mcp', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5_000),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + config.token },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } }),
    });
    assert.equal(response.status, 200);
    const { result } = await response.json();
    assert.ok(!result.isError, result.content[0].text);
    received.push(result);
    const [text, ...images] = result.content;
    assert.equal(text.type, 'text');
    if (!args.includeImages) assert.equal(images.length, 0);
    return { job: JSON.parse(text.text), images };
  }
  async function run(name) {
    const { job: { jobId } } = await call(name, { file: 'test', nodeId });
    assert.ok(jobId);
    const deadline = Date.now() + 12_000;
    while (Date.now() < deadline) {
      await wait(20);
      const { job } = await call('stat', { jobId });
      assert.equal(job.jobId, jobId);
      if (!['running', 'queued'].includes(job.status)) return job;
    }
    assert.fail('Timed out waiting for the test CLI.');
  }
  function checkCleanup() {
    assert.deepEqual(readdirSync(join(root, 'work')), []);
    assert.equal(new Set(runs.map(run => run.cwd)).size, runs.length);
    for (const { cwd } of runs) assert.equal(existsSync(cwd), false);
    const publicData = JSON.stringify([logs, received]);
    assert.ok(!publicData.includes(base));
    assert.doesNotMatch(publicData, /file:\/\/|\.gemini|\.system_generated|output\.txt|untrusted-note/);
  }
  return { call, run, runs, checkCleanup };
}

test('recover metadata and an actual viewed PNG from verified child CLI spills through MCP', async t => {
  const { run, call, runs, checkCleanup } = await fixture(t, 'read');
  const peek = await run('peek');
  assert.equal(peek.status, 'reported_completed', JSON.stringify(peek.result));
  assert.equal(peek.result.report.metadata, 'complete');
  assert.match(peek.result.report.evidence, /10:2/);
  assert.deepEqual((await call('stat', { jobId: peek.jobId, includeImages: true })).images, []);
  checkCleanup();

  const review = await run('review');
  assert.equal(review.status, 'reported_completed', JSON.stringify(review.result));
  assert.equal(review.result.report.metadata, 'complete');
  assert.equal(review.result.report.pixels, 'full');
  assert.ok(review.result.report.evidence.includes(evidence));
  assert.deepEqual(runs.map(run => run.files), [[], [], ['10-1.png']]);
  const { images } = await call('stat', { jobId: review.jobId, includeImages: true });
  assert.deepEqual(images, [{ type: 'image', mimeType: 'image/png', data: base64 }]);
  assert.deepEqual((await call('stat', { jobId: review.jobId })).images, []);
  checkCleanup();
});

test('a viewer claim without a matching read_file event leaves the recovered review partial', async t => {
  const { run, runs, checkCleanup } = await fixture(t, 'no-tool');
  const job = await run('review');
  assert.equal(job.status, 'partial', JSON.stringify(job.result));
  assert.equal(job.result.report.metadata, 'complete');
  assert.equal(job.result.report.pixels, 'none');
  assert.ok(!job.result.report.evidence.includes(evidence));
  assert.deepEqual(runs.map(run => run.files), [[], ['10-1.png']]);
  checkCleanup();
});

test('a valid transcript and target ID cannot authorize recovery from another file', async t => {
  const { run, call, runs, checkCleanup } = await fixture(t, 'wrong-file');
  const job = await run('review');
  assert.notEqual(job.status, 'reported_completed');
  assert.notEqual(job.result.report?.metadata, 'complete');
  assert.notEqual(job.result.report?.pixels, 'full');
  assert.deepEqual(runs.map(run => run.files), [[]]);
  assert.deepEqual((await call('stat', { jobId: job.jobId, includeImages: true })).images, []);
  checkCleanup();
});
