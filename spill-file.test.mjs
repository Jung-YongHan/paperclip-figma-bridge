import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { readSpill } from './spill-file.mjs';

function setup(t) {
  const base = fs.mkdtempSync(join(fs.realpathSync.native(tmpdir()), 'spill-test-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'job-1');
  function put(relative, value = 'test') {
    const path = join(root, relative);
    fs.mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path, value, { mode: 0o600 });
    return path;
  }
  const path = put('.system_generated/steps/27/output.txt');
  // Anchor the fake job clock to the filesystem, not the host clock. Some
  // filesystems delay updates to their timestamp clock by several milliseconds.
  const s = fs.lstatSync(path);
  const startedAt = Math.floor(Math.min(s.birthtimeMs, s.mtimeMs));
  const request = { path, roots:[root], startedAt };
  function denied(overrides = {}) {
    assert.throws(() => readSpill({...request, ...overrides}), error =>
      error.message === 'Unavailable local response.' && !error.path && !error.cause);
  }
  return { base, root, path, put, request, denied };
}

test('returns the original bytes from either authorized root in accepted spill formats', t => {
  const {root, path, put, request} = setup(t);
  assert.deepEqual(readSpill(request), Buffer.from('test'));
  const other = join(root, '..', 'job-2');
  fs.mkdirSync(other, {mode:0o700});
  const png = Buffer.from([137,80,78,71,13,10,26,10]);
  for (const name of ['blob', 'output.xml', 'tool-result.json', 'screenshot.png',
    'abcdef-123.bin', '000.tmp', 'output.dat', 'inline.base64', 'response.b64.txt']) {
    const file = put('steps/9/' + name, png);
    const result = readSpill({...request, roots:[other,root], path:file, maxBytes:png.length});
    assert.ok(Buffer.isBuffer(result));
    assert.deepEqual(result,png);
  }
  assert.deepEqual(readSpill({...request, roots:[other,root], path}), Buffer.from('test'));
});

test('denies traversal, path aliases, ambiguous roots, malformed inputs and sibling jobs', t => {
  const {root, path, put, denied} = setup(t);
  const sibling = put('../job-10/output.txt');
  for (const candidate of [null, {}, new URL('file:///tmp/no'), 'output.txt', '.', sibling,
    root + '/../job-10/output.txt', root + '/./output.txt', path + '/', path + '\0evil',
    root + '//.system_generated/steps/27/output.txt', root, root + '/missing.txt',
    put('a%2fb.txt'), put('bad\\name.txt'), put('bad\nname.txt')]) denied({path:candidate});
  for (const roots of [null, [], [root+'/..'], [root+'/'], ['.'], ['/'], root, [undefined]]) denied({roots});
  for (const startedAt of [NaN, Infinity, 1.5, 0, -1, '1', undefined]) denied({startedAt});
  assert.throws(() => readSpill(null), /^Error: Unavailable local response\.$/);
});

test('only output files are eligible, never hidden settings, credentials, logs or code', t => {
  const {put, denied} = setup(t);
  for (const name of ['.env', '.ssh/id_rsa', '.hidden/response.txt', 'work/.system_generated',
    '.system_generated/logs/1.json', '.system_generated/Logs/output.txt', '.system_generated/steps/.logs/detail.txt',
    'credentials.json', 'local.config.json', 'auth.json', 'access-token.txt', 'read.log.txt', 'script.js', 'run.sh'])
    denied({path:put(name)});
});

test('rejects symlinks even to the same file, directory or canonical root and rejects hardlinks', t => {
  const {base, root, path, denied} = setup(t);
  const fileLink = join(root, 'link.txt');
  fs.symlinkSync(path, fileLink);
  denied({path:fileLink});
  const dirLink = join(root, 'link');
  fs.symlinkSync(dirname(path), dirLink, 'dir');
  denied({path:join(dirLink, 'output.txt')});
  const rootLink = join(base,'link');
  fs.symlinkSync(root,rootLink,'dir');
  denied({roots:[rootLink],path:rootLink + path.slice(root.length)});
  denied({roots:[join(rootLink,'.system_generated')],path:rootLink + path.slice(root.length)});
  const hard = join(root, 'hard.txt');
  fs.linkSync(path, hard);
  denied({path:hard});
  denied();
});

test('rejects unsafe permissions, wrong owner, directories and non-regular files before opening', t => {
  const {root, path, denied} = setup(t);
  for (const entry of [path,dirname(path),root]) {
    const original = fs.lstatSync(entry).mode & 0o777;
    for (const bit of [0o002,0o020]) {
      fs.chmodSync(entry, original | bit);
      denied();
    }
    fs.chmodSync(entry, original);
  }
  denied({path:dirname(path)});
  const fifo = join(root, 'pipe.bin');
  execFileSync('mkfifo', [fifo]);
  denied({path:fifo});
  const uid = process.getuid();
  t.mock.method(process, 'getuid', () => uid + 1);
  denied();
});

test('both creation and modification must be fresh, with less than one millisecond of rounding', t => {
  const {path,request,denied} = setup(t);
  const start = request.startedAt;
  fs.utimesSync(path, start/1000, (start-0.5)/1000);
  assert.equal(readSpill(request).toString(), 'test');
  fs.utimesSync(path, start/1000, (start-2)/1000);
  denied();
  const later = start + 30_000;
  fs.utimesSync(path, later/1000, later/1000);
  denied({startedAt:later});
});

test('enforces byte limits before reading and never allocates from an untrusted size', t => {
  const {path, denied} = setup(t);
  for (const maxBytes of [0, -1, 1.5, '4', 3, Infinity, NaN, 12 * 1024 * 1024 + 1]) denied({maxBytes});
  fs.truncateSync(path, 12 * 1024 * 1024 + 1);
  const spy = t.mock.method(fs,'readSync', () => { throw Error('must reject before reading'); });
  denied();
  assert.equal(spy.mock.callCount(), 0);
});

test('bounded reads can be short and an unexpected EOF fails closed', t => {
  const {request, denied} = setup(t);
  const read = fs.readSync;
  const spy = t.mock.method(fs, 'readSync', (fd, bytes, offset, length, position) =>
    read(fd,bytes,offset,Math.min(1,length),position));
  assert.equal(readSpill(request).toString(), 'test');
  assert.equal(spy.mock.callCount(),4);
  spy.mock.mockImplementation(() => 0);
  denied();
});

test('rechecks pinned identity if a directory or file changes during read and releases descriptors', t => {
  const {path, denied} = setup(t);
  const open = t.mock.method(fs, 'openSync');
  const close = t.mock.method(fs, 'closeSync');
  const read = fs.readSync;
  t.mock.method(fs, 'readSync', (...args) => {
    const n = read(...args);
    fs.renameSync(dirname(path), dirname(path) + '-old');
    fs.mkdirSync(dirname(path), {mode:0o700});
    fs.writeFileSync(path,'fake');
    return n;
  });
  denied();
  assert.ok(open.mock.callCount() > 1);
  assert.equal(open.mock.callCount(),close.mock.callCount());
});

test('rejects a file growing during a bounded read', t => {
  const {path, denied} = setup(t);
  const read = fs.readSync;
  t.mock.method(fs, 'readSync', (...args) => {
    const n = read(...args);
    fs.appendFileSync(path,'more');
    return n;
  });
  denied({maxBytes:4});
});
