import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'bridge-setup-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  for (const file of ['setup.mjs', 'files.mjs', 'file-url.mjs', 'storage.mjs', 'queue.mjs'])
    copyFileSync(new URL('./' + file, import.meta.url), join(root, file));
  const path = join(root, 'local.config.json');
  const run = (env = {}, args = [], input = 'https://figma.com/design/Sample123/Name?node-id=1-2&t=sensitive') =>
    spawnSync(process.execPath, ['setup.mjs', ...args], {
      cwd: root, encoding: 'utf8', input: input + '\n', timeout: 5000,
      env: { AGY_PATH: process.execPath, ...env }
    });
  return { path, run, read: () => JSON.parse(readFileSync(path, 'utf8')) };
}

test('setup writes only a canonical URL and does not rotate or print secrets on rerun', t => {
  const { run, path, read } = fixture(t);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const config = read();
  assert.equal(config.port, 8849);
  assert.equal(config.maxConcurrent, 2);
  assert.equal(config.maxQueued, 16);
  assert.equal(config.model, null);
  assert.equal(config.fileUrl, 'https://www.figma.com/design/Sample123/Bridge-Design');
  assert.match(config.token, /^[a-f0-9]{64}$/);
  assert.ok(!result.stdout.includes(config.token));
  assert.equal(run({ BRIDGE_PORT: '8900' }).status, 0);
  assert.deepEqual(config, read());
  assert.equal(run({}, ['token']).stdout, config.token);
  if (process.platform !== 'win32') {
    assert.equal(statSync(path).mode & 0o777, 0o600);
    chmodSync(path, 0o644);
    const denied = run({}, ['token']);
    assert.equal(denied.status, 1);
    assert.equal(denied.stdout, '');
  }
});

test('explicit setup overrides work and invalid choices leave no config behind', t => {
  const { run, path, read } = fixture(t);
  for (const env of [{ BRIDGE_PORT: '23' }, { BRIDGE_PORT: '99999' }, { AGY_PATH: 'relative' }, { AGY_MODEL: '--flag' }])
    assert.equal(run(env).status, 1);
  assert.equal(run({}, [], 'https://example.org/design/Sample123/Test').status, 1);
  assert.ok(!existsSync(path));
  assert.equal(run({ BRIDGE_PORT: '8989', AGY_MODEL: 'model-abc' }).status, 0);
  assert.equal(read().model, 'model-abc');
  assert.equal(read().port, 8989);
});

test('empty setup needs no manually created file',t=>{
  const {run,read}=fixture(t);
  assert.equal(run({},['--empty'],'').status,0);
  assert.equal(read().fileUrl,null);
});
